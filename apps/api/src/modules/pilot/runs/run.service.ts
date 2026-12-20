import { ErrorCodes } from "@jobpilot/contracts/errors";
import {
  type PilotRun,
  type PilotRunResultInput,
  pilotRunSchema,
  type ReportPilotUsageInput,
} from "@jobpilot/contracts/pilot";
import { pilotChannel } from "@jobpilot/contracts/sse";
import { inject, injectable } from "@needle-di/core";
import { badRequest, conflict, findOwned, notFound } from "@/common/errors";
import { publish } from "@/common/sse";
import {
  type PilotRun as PilotRunModel,
  type PilotRunOutcome,
  type Prisma,
  PrismaClient,
} from "@/generated/prisma/client";
import { guardApply } from "@/modules/feed/jobs/apply-guard";
import { revertApplyingJobs } from "@/modules/feed/jobs/applying";
import { publishJobUpdated } from "@/modules/feed/jobs/job-events";
import { parseJobRef } from "../job-subject";
import { finishRequests, publishRequest } from "../requests/request-row";
import { RUN_TTL_MS, startRun } from "./run-start";

/** Counted from `startedAt`, so a stuck driver that keeps heartbeating still expires. */
const MAX_RUN_LIFETIME_MS = 25 * 60 * 1000;

function toPilotRun(row: PilotRunModel): PilotRun {
  return pilotRunSchema.parse(row);
}

const alreadyFinished = () => conflict("Run is already finished.", ErrorCodes.PILOT_CONFLICT);
const stoppingRun = () => conflict("Run is stopping.", ErrorCodes.PILOT_CONFLICT);

/** The agent's answer to work asked for in chat; done needs one. */
function replyFromResult(run: PilotRunModel, body: PilotRunResultInput): string | null {
  if (!run.askedInChat) {
    return null;
  }
  const reply = body.detail?.reply ?? null;
  // Closing without it would leave the user waiting on an answer with no error.
  if (body.outcome === "done" && reply === null) {
    throw badRequest("A done result for work asked in chat needs detail.reply.");
  }
  return reply;
}

/**
 * Posts the run's chat message. A chat reply also answers every user message sent before the run
 * started; later ones wait for the next reply.
 */
async function postReply(
  tx: Prisma.TransactionClient,
  run: PilotRunModel,
  reply: string,
  now: Date,
) {
  const { userId } = run;
  if (run.taskType === "chat.reply") {
    await tx.pilotMessage.updateMany({
      where: { userId, author: "user", answeredAt: null, createdAt: { lte: run.startedAt } },
      data: { answeredAt: now },
    });
  }
  return tx.pilotMessage.create({
    data: { userId, author: "pilot", body: reply, runId: run.id },
  });
}

interface CloseOptions {
  summary?: string | null;
  /** Posted as the pilot's message in the conversation, in the same transaction. */
  reply?: string | null;
}

type ControlState = "running" | "pausing" | "paused" | "stopping";

interface RunControl {
  state: Exclude<ControlState, "running">;
  expiresAt: number;
}

@injectable()
export class RunService {
  // Like live steps, these controls belong to the live run on this API process.
  private readonly controls = new Map<string, RunControl>();
  private readonly controlEpoch = crypto.randomUUID();

  constructor(private readonly prisma: PrismaClient = inject(PrismaClient)) {}

  async start(userId: string, taskId: string) {
    const { run, startedJob, requests } = await guardApply(this.prisma, userId, () =>
      this.prisma.$transaction((tx) => startRun(tx, userId, taskId)),
    );
    if (startedJob) {
      publishJobUpdated(userId, startedJob);
    }
    for (const request of requests) {
      publishRequest(userId, request, "request.updated");
    }
    const started = toPilotRun(run);
    publish(
      pilotChannel,
      { userId },
      { type: "run.started", runId: started.id, taskType: started.taskType },
    );
    return started;
  }

  async get(userId: string, id: string) {
    return toPilotRun(await this.findRun(userId, id));
  }

  async heartbeat(userId: string, id: string) {
    const run = await findOwned(
      (where) =>
        this.prisma.pilotRun.findFirst({ where, select: { startedAt: true, finishedAt: true } }),
      { id, userId },
      "Run",
    );
    if (run.finishedAt) {
      throw alreadyFinished();
    }

    const now = Date.now();
    const ceiling = run.startedAt.getTime() + MAX_RUN_LIFETIME_MS;
    const [updated] = await this.prisma.pilotRun.updateManyAndReturn({
      where: { id, userId, finishedAt: null },
      data: {
        heartbeatAt: new Date(now),
        expiresAt: new Date(Math.min(now + RUN_TTL_MS, ceiling)),
      },
    });
    if (!updated) {
      throw alreadyFinished();
    }
    return toPilotRun(updated);
  }

  async reportUsage(userId: string, id: string, body: ReportPilotUsageInput) {
    const [updated] = await this.prisma.pilotRun.updateManyAndReturn({
      where: { id, userId },
      data: body,
    });
    if (!updated) {
      throw notFound("Run not found");
    }
    return toPilotRun(updated);
  }

  /** The host gave up on the run. A repeat call returns it unchanged. */
  async cancel(userId: string, id: string) {
    const existing = await this.findRun(userId, id);
    if (existing.finishedAt) {
      return toPilotRun(existing);
    }
    const run = await this.close(userId, existing, "cancelled");
    publish(pilotChannel, { userId }, { type: "run.finished", runId: id, outcome: "cancelled" });
    return run;
  }

  /** Asks the host to stop the run; the host types a stop line and cancels it. */
  async interrupt(userId: string, id: string) {
    const run = await this.findControllableRun(userId, id);
    this.rememberControl(run, "stopping");
    publish(pilotChannel, { userId }, { type: "run.interrupt", runId: id });
    return { ok: true as const };
  }

  /** Asks the host to type the text into the session working the run. */
  async steer(userId: string, id: string, text: string) {
    await this.findOpenRun(userId, id);
    publish(pilotChannel, { userId }, { type: "run.steer", runId: id, text });
    return { ok: true as const };
  }

  async getControl(userId: string, id: string) {
    await this.findControllableRun(userId, id);
    return this.control(id);
  }

  async setPaused(userId: string, id: string, paused: boolean) {
    const run = await this.findControllableRun(userId, id);
    const current = this.controls.get(id);
    if (current?.state === "stopping") {
      throw stoppingRun();
    }
    if (!paused) {
      this.controls.delete(id);
    } else if (!current) {
      this.rememberControl(run, "pausing");
    }
    return this.control(id);
  }

  /** A pause takes effect when the worker reaches a checkpoint, not mid-request. */
  async checkpoint(userId: string, id: string) {
    await this.findControllableRun(userId, id);
    const control = this.controls.get(id);
    if (control?.state === "stopping") {
      throw stoppingRun();
    }
    if (control?.state === "pausing") {
      control.state = "paused";
    }
    return this.control(id);
  }

  private rememberControl(run: PilotRunModel, state: RunControl["state"]) {
    const now = Date.now();
    for (const [id, control] of this.controls) {
      if (control.expiresAt <= now) {
        this.controls.delete(id);
      }
    }
    this.controls.set(run.id, { state, expiresAt: run.startedAt.getTime() + MAX_RUN_LIFETIME_MS });
  }

  private control(id: string): { state: ControlState; epoch: string } {
    return { state: this.controls.get(id)?.state ?? "running", epoch: this.controlEpoch };
  }

  private async findControllableRun(userId: string, id: string) {
    const run = await this.findOpenRun(userId, id);
    if (run.expiresAt.getTime() <= Date.now()) {
      this.controls.delete(id);
      throw conflict("Run has expired.", ErrorCodes.PILOT_CONFLICT);
    }
    return run;
  }

  /** A repeat call returns the finished run unchanged. */
  async recordResult(userId: string, id: string, body: PilotRunResultInput) {
    const existing = await this.findRun(userId, id);
    if (existing.finishedAt) {
      return toPilotRun(existing);
    }

    const reply = replyFromResult(existing, body);
    const run = await this.close(userId, existing, body.outcome, { summary: body.summary, reply });
    publish(pilotChannel, { userId }, { type: "run.finished", runId: id, outcome: body.outcome });
    return run;
  }

  private async findOpenRun(userId: string, id: string) {
    const run = await this.findRun(userId, id);
    if (run.finishedAt) {
      throw alreadyFinished();
    }
    return run;
  }

  private findRun(userId: string, id: string) {
    return findOwned((where) => this.prisma.pilotRun.findFirst({ where }), { id, userId }, "Run");
  }

  private async close(
    userId: string,
    existing: PilotRunModel,
    outcome: PilotRunOutcome,
    { summary = null, reply = null }: CloseOptions = {},
  ) {
    const runId = existing.id;
    const { finished, requests, message } = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      // Otherwise the job stays `applying` until the stale sweep.
      if (outcome === "cancelled" && existing.taskType === "job.apply") {
        await revertApplyingJobs(tx, userId, [parseJobRef(existing.payload)]);
      }
      const [row] = await tx.pilotRun.updateManyAndReturn({
        where: { id: runId, userId, finishedAt: null },
        data: { finishedAt: now, outcome, summary },
      });
      if (!row) {
        throw conflict("Run was finished concurrently.", ErrorCodes.PILOT_CONFLICT);
      }
      return {
        finished: row,
        message: reply ? await postReply(tx, existing, reply, now) : null,
        requests: await finishRequests(tx, [runId], outcome, now),
      };
    });
    this.controls.delete(runId);
    for (const request of requests) {
      publishRequest(userId, request, "request.updated");
    }
    if (message) {
      publish(pilotChannel, { userId }, { type: "message.created", message });
    }
    return toPilotRun(finished);
  }
}
