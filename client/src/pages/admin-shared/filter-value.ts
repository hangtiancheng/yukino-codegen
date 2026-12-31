import { idStringSchema } from "@/shared/schemas";
export function optionalTrimmed(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function optionalId(value: string): string | undefined {
  return idStringSchema.safeParse(value.trim()).data;
}

export function validateIdFilters(form: HTMLFormElement): boolean {
  for (const input of form.querySelectorAll<HTMLInputElement>(
    'input[inputmode="numeric"]',
  )) {
    if (optionalTrimmed(input.value) && !optionalId(input.value)) {
      input.setCustomValidity("Enter a positive ID up to 9223372036854775807.");
      input.reportValidity();
      input.setCustomValidity("");
      return false;
    }
  }
  return true;
}
