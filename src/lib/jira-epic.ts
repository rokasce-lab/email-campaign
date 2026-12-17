export type JiraEpic = {
  key: string;
  url: string;
  summary: string;
  status: { name: string; category: "new" | "indeterminate" | "done" };
  assignee: string | null;
  labels: string[];
  dueDate: string | null;
  activityEndDate: string | null;
  description: string;
  updated: string;
};

export type JiraRead = { ok: true; epic: JiraEpic } | { ok: false; error: string };
