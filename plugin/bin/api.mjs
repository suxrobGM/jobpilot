// @ts-check
// Calls the JobPilot API as the session's user. Node's fetch does TLS through OpenSSL, so it works
// inside the Codex Windows sandbox, where Schannel-based HTTP clients cannot get credentials.
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const USAGE = `usage: jobpilot-api <METHOD> <path> [--query key=value]... [--data <json>|@<file>|-] [--out <file>]
       jobpilot-api checkpoint <run-id>

  jobpilot-api GET /api/user
  jobpilot-api GET /api/applications --query search=Acme --query limit=100
  jobpilot-api POST /api/feeds --data @body.json
  jobpilot-api GET /api/resumes/3/pdf --out resume-3.pdf`;

const REQUEST_TIMEOUT_MS = 120_000;

// The API refuses skill trees too old for it, so every call says which one this is.
const PLUGIN_MANIFEST = fileURLToPath(new URL("../.claude-plugin/plugin.json", import.meta.url));
const PLUGIN_VERSION = /** @type {{ version: string }} */ (
  JSON.parse(readFileSync(PLUGIN_MANIFEST, "utf8"))
).version;

/**
 * @typedef {object} ApiRequest
 * @property {string} method HTTP method, upper-cased.
 * @property {string} path API-relative path as given on the command line.
 * @property {[string, string][]} query Query parameters, URL-encoded when the URL is built.
 * @property {string | null} data Inline JSON, `@<file>`, or `-` for stdin.
 * @property {string | null} out File that receives the response body instead of stdout.
 */

/** A usage or request failure reported on stderr without a stack trace. */
class CliError extends Error {
  /**
   * @param {string} message
   * @param {number} exitCode 2 for bad usage, 1 for a failed request.
   */
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/**
 * @param {string} message
 * @param {number} [exitCode]
 * @returns {never}
 */
function fail(message, exitCode = 2) {
  throw new CliError(message, exitCode);
}

/**
 * The error body's stable `code` plus a trailing space, or "" when the body has none.
 * @param {string} body
 * @returns {string}
 */
function errorCode(body) {
  try {
    const code = JSON.parse(body)?.code;
    return typeof code === "string" ? `${code} ` : "";
  } catch {
    return "";
  }
}

/**
 * @param {string[]} argv Arguments after the script path.
 * @returns {ApiRequest}
 */
function parseArgs(argv) {
  const [method, path, ...rest] = argv;
  if (!method || !path || method === "--help" || method === "-h") {
    fail(USAGE);
  }

  /** @type {ApiRequest} */
  const request = { method: method.toUpperCase(), path, query: [], data: null, out: null };
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1] ?? null;
    if (value === null) {
      fail(`${flag} needs a value\n\n${USAGE}`);
    }

    if (flag === "--query" || flag === "-q") {
      const separator = value.indexOf("=");
      if (separator < 1) {
        fail(`--query takes key=value, got "${value}"`);
      }
      request.query.push([value.slice(0, separator), value.slice(separator + 1)]);
    } else if (flag === "--data" || flag === "-d") {
      request.data = value;
    } else if (flag === "--out" || flag === "-o") {
      request.out = value;
    } else {
      fail(`unknown option ${flag}\n\n${USAGE}`);
    }
  }
  return request;
}

/**
 * Resolves `--data` to the JSON text to send, rejecting invalid JSON before any request.
 * @param {string | null} data
 * @returns {string | null}
 */
function readBody(data) {
  if (data === null) {
    return null;
  }

  let text = data;
  if (data === "-") {
    text = readFileSync(0, "utf8");
  } else if (data.startsWith("@")) {
    text = readFileSync(data.slice(1), "utf8");
  }

  // Windows PowerShell 5.1 writes UTF-8 files with a BOM, which JSON.parse rejects.
  text = text.replace(/^﻿/, "");
  try {
    JSON.parse(text);
  } catch (error) {
    fail(`request body is not valid JSON: ${/** @type {Error} */ (error).message}`);
  }
  return text;
}

/**
 * @param {string} base The JOBPILOT_API origin.
 * @param {string} rawPath
 * @param {[string, string][]} query
 * @returns {URL}
 */
function buildUrl(base, rawPath, query) {
  // Git Bash rewrites a leading-slash argument into a Windows path, so "api/user" is accepted too.
  const path = rawPath.startsWith("api/") ? `/${rawPath}` : rawPath;
  // Only API-relative paths, so the bearer token can never reach another origin.
  if (!path.startsWith("/") || path.startsWith("//")) {
    fail(`path must be API-relative, like /api/user - got "${rawPath}"`);
  }
  const url = new URL(base.replace(/\/+$/, "") + path);
  if (url.origin !== new URL(base).origin) {
    fail(`path "${path}" leaves ${base}`);
  }
  for (const [key, value] of query) {
    url.searchParams.append(key, value);
  }
  return url;
}

/** @param {ApiRequest} request */
async function send(request) {
  const base = process.env.JOBPILOT_API;
  if (!base) {
    fail("JOBPILOT_API is unset - this session is not running inside the JobPilot terminal host");
  }

  const url = buildUrl(base, request.path, request.query);
  const body = readBody(request.data);
  /** @type {Record<string, string>} */
  const headers = { accept: "application/json", "x-jobpilot-version": PLUGIN_VERSION };
  if (process.env.JOBPILOT_API_TOKEN) {
    headers.authorization = `Bearer ${process.env.JOBPILOT_API_TOKEN}`;
  }
  if (body !== null) {
    headers["content-type"] = "application/json";
  }

  /** @type {Response} */
  let response;
  try {
    response = await fetch(url, {
      method: request.method,
      headers,
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const failure = /** @type {Error & { cause?: Error }} */ (error);
    fail(
      `${request.method} ${request.path} failed: ${failure.cause?.message ?? failure.message}`,
      1,
    );
  }

  if (!response.ok) {
    const detail = await response.text();
    fail(
      `HTTP ${response.status} ${errorCode(detail)}${request.method} ${request.path}${detail ? `\n${detail}` : ""}`,
      1,
    );
  }

  return response;
}

/** @param {string | undefined} id */
async function waitAtCheckpoint(id) {
  if (!id || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    fail("checkpoint needs a run UUID");
  }
  /** @param {string} action */
  const post = (action) =>
    send({
      method: "POST",
      path: `/api/pilot/runs/${id}/${action}`,
      query: [],
      data: null,
      out: null,
    });
  let lastHeartbeat = 0;
  let pauseEpoch = null;
  while (true) {
    const { state, epoch } = await (await post("checkpoint")).json();
    if (!epoch || (pauseEpoch && epoch !== pauseEpoch)) {
      fail("Run control changed while paused; do not continue this run", 1);
    }
    if (state === "running") {
      process.stdout.write('{"state":"running"}\n');
      return;
    }
    if (state !== "paused") {
      fail("Unexpected checkpoint response; do not continue this run", 1);
    }
    pauseEpoch = epoch;
    if (Date.now() - lastHeartbeat >= 60_000) {
      await (await post("heartbeat")).text();
      lastHeartbeat = Date.now();
    }
    await delay(10_000);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "checkpoint") {
    if (args.length !== 2) {
      fail("usage: jobpilot-api checkpoint <run-id>");
    }
    return waitAtCheckpoint(args[1]);
  }

  const request = parseArgs(args);
  const response = await send(request);
  if (request.out !== null) {
    const bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(request.out, bytes);
    process.stderr.write(`saved ${bytes.length} bytes to ${request.out}\n`);
    return;
  }

  process.stdout.write(await response.text());
}

// process.exit() with fetch handles still open aborts Node on Windows, so only set the exit code.
try {
  await main();
} catch (error) {
  if (!(error instanceof CliError)) {
    throw error;
  }
  process.stderr.write(`${error.message}\n`);
  process.exitCode = error.exitCode;
}
