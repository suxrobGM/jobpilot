"use client";

import { type ReactElement, useState } from "react";
import { Alert, Button, Link, Stack, TextField, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { searchUsPostings } from "@/api/us-postings";

interface UsPostingsProps {
  links: string[];
  onPick: (url: string) => void;
  full: boolean;
}

export function UsPostings(props: UsPostingsProps): ReactElement {
  const { links, onPick, full } = props;
  const [title, setTitle] = useState("");
  const query = useQuery({
    queryKey: ["us-postings", title.trim()],
    queryFn: ({ signal }) => searchUsPostings(title.trim(), signal),
    enabled: false,
    retry: false,
  });
  function search(): void {
    if (title.trim() && !query.isFetching) {
      void query.refetch();
    }
  }
  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1}>
        <TextField
          fullWidth
          label="US job title"
          size="small"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              search();
            }
          }}
          helperText="Search sends the title to The Jobs API and shows up to 10 matches from its free daily US feed."
        />
        <Button type="button" disabled={!title.trim()} loading={query.isFetching} onClick={search}>
          Search
        </Button>
      </Stack>
      {query.isError && (
        <Alert severity="warning">Search is unavailable. You can still paste links above.</Alert>
      )}
      {query.data?.length === 0 && <Typography>No matches today. Try a broader title.</Typography>}
      {query.data?.map((job) => (
        <Stack key={job.url} direction="row" spacing={1} sx={{ justifyContent: "space-between" }}>
          <Stack>
            <Link href={job.url} target="_blank" rel="noopener noreferrer">
              {job.title}
            </Link>
            <Typography variant="body2">
              {[job.organization, job.locations[0]?.label].filter(Boolean).join(" · ")}
            </Typography>
          </Stack>
          <Button
            type="button"
            disabled={full || links.includes(job.url)}
            onClick={() => onPick(job.url)}
          >
            {links.includes(job.url) ? "Selected" : "Select"}
          </Button>
        </Stack>
      ))}
    </Stack>
  );
}
