import { DEFAULT_TEMPLATE_KIT, templateKitOf, type TemplateKitId } from "@/lib/template-kits";
import { nordpass } from "./nordpass";
import { nordvpn } from "./nordvpn";
import type { TemplateKit } from "./types";

export type { TemplateKit } from "./types";

export const KITS: Record<TemplateKitId, TemplateKit> = { nordvpn, nordpass };

/** The kit a stored id names; the default kit for none or one the app no longer has. */
export const kitFor = (id: string | null | undefined): TemplateKit => KITS[templateKitOf(id ?? DEFAULT_TEMPLATE_KIT)];
