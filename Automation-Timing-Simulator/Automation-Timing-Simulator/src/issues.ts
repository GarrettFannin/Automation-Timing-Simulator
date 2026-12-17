import type { z } from "zod";

export interface Issue {
  severity: "error" | "warning";
  /** Where the problem is, e.g. "blocks[1] Clamp > params.extend_time" */
  where: string;
  message: string;
}

export function zodIssues(error: z.ZodError, prefix: string): Issue[] {
  return error.issues.map((issue) => ({
    severity: "error" as const,
    where: [prefix, issue.path.map(String).join(".")].filter(Boolean).join(" > "),
    message: issue.message,
  }));
}

export function hasErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.severity === "error");
}

export function formatIssues(issues: Issue[]): string {
  return issues.map((i) => `${i.severity.toUpperCase().padEnd(7)} ${i.where}: ${i.message}`).join("\n");
}
