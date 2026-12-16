/**
 * SDDC Manager spec validations: start one (POST …/validations), then poll its result
 * (GET …/validations/<id>) until it completes. Used before creating domains, clusters and
 * edge clusters, and before expanding or shrinking a cluster.
 */
import { api } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { vcf } from "./api";

type Json = Parameters<typeof api.post>[1];

export interface ValidationCheck {
  description?: string;
  severity?: string;
  resultStatus?: string;
  errorResponse?: { message?: string; errorCode?: string; remediationMessage?: string };
  nestedValidationChecks?: ValidationCheck[];
}

export interface Validation {
  id: string;
  description?: string;
  executionStatus?: string;
  resultStatus?: string;
  validationChecks?: ValidationCheck[];
}

/** Checks that didn't pass, flattened, as "description: message". */
export function failures(v: Validation): string[] {
  const out: string[] = [];
  const walk = (cs?: ValidationCheck[]) =>
    cs?.forEach((c) => {
      if (c.resultStatus === "FAILED") out.push([c.description, c.errorResponse?.message, c.errorResponse?.remediationMessage].filter(Boolean).join(": "));
      walk(c.nestedValidationChecks);
    });
  walk(v.validationChecks);
  return out;
}

type Paged = { elements?: Validation[] };
const RUNNING = ["IN_PROGRESS", "CANCELLATION_IN_PROGRESS"];

/** A validation, or the one in a page of validations (some GETs answer `PageOfValidation`). */
function one(v: Validation | Paged, id?: string): Validation {
  if ("elements" in v && Array.isArray(v.elements)) {
    const got = v.elements.find((x) => !id || x.id === id) ?? v.elements[0];
    if (!got) throw new Error(tr("SDDC Manager answered no validation"));
    return got;
  }
  return v as Validation;
}

export class ValidationFailed extends Error {
  constructor(public validation: Validation) {
    const f = failures(validation);
    super(f.length ? tr("The validation failed: {checks}", { checks: f.join("; ") }) : tr("The validation failed."));
  }
}

/**
 * Starts a validation at `start` (a gateway path, or a full `/platform/vcf-ops/…` path when
 * `ops`), polls `<poll>/<id>` and resolves with the finished validation; rejects with
 * [`ValidationFailed`] when it didn't pass.
 */
export async function validate(opts: { start: string; poll: string; body: Json; ops?: boolean; timeoutMs?: number; onProgress?: (v: Validation) => void }): Promise<Validation> {
  let v = one(opts.ops ? await api.post<Validation | Paged>(`/platform/vcf-ops/${opts.start}`, opts.body) : await vcf.post<Validation | Paged>(opts.start, opts.body));
  const until = Date.now() + (opts.timeoutMs ?? 600_000);
  for (let wait = 1500; RUNNING.includes(v.executionStatus ?? "IN_PROGRESS"); wait = Math.min(wait * 1.4, 8000)) {
    if (Date.now() > until) throw new Error(tr("The validation is still running in SDDC Manager: look at it again later."));
    opts.onProgress?.(v);
    await new Promise((r) => setTimeout(r, wait));
    v = one(await vcf.get<Validation | Paged>(`${opts.poll}/${encodeURIComponent(v.id)}`), v.id);
  }
  opts.onProgress?.(v);
  // FAILED_WITH_WARNINGS is a failure too; only SUCCEEDED lets the operation start.
  if (v.executionStatus !== "COMPLETED" || v.resultStatus !== "SUCCEEDED") throw new ValidationFailed(v);
  return v;
}
