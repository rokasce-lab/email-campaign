import type { AssetKind, AssetSpec } from "@/lib/schemas/types";

type VersionSummary = {
  id: string;
  versionNo: number;
  filename: string;
  source: "ai" | "designer_upload" | "library_reuse" | "braze_url";
  width: number;
  height: number;
  bytes: number;
  createdAt: string;
};

export type AssetRow = {
  id: string;
  kind: AssetKind;
  label: string;
  status: string;
  spec: AssetSpec;
  /** `ai_generations.model` behind the current version, when it is AI-made. */
  generationModel: string | null;
  version: {
    id: string;
    filename: string;
    width: number;
    height: number;
    bytes: number;
    altText: string | null;
    publicUrl: string | null;
    versionNo: number;
    source: "ai" | "designer_upload" | "library_reuse" | "braze_url";
    promptUsed: string | null;
  } | null;
  /** Every version, newest first. */
  versions: VersionSummary[];
};
