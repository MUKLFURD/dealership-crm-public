/** {{variables}} in instructions and templates. Names are letters, digits and underscores. */
export const VAR_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** Filled in by the CRM itself, so projects never need to set them. */
export const BUILT_IN_VARS: Record<string, string> = {
  first_name: "Customer's first name",
  last_name: "Customer's last name",
  vehicle: 'The vehicle the customer asked about',
  salesperson: 'Name of the person sending the email',
  project_name: 'Project name',
  dealership: 'Dealership name',
  address: 'Dealership address',
  website: 'Dealership website',
};

export function findVariables(...texts: string[]): string[] {
  const names = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(VAR_RE)) names.add(m[1].toLowerCase());
  return [...names].sort();
}

/** Replaces every variable that has a non-empty value; unknown ones are left as they are. */
export function fillVariables(text: string, values: Record<string, string>): string {
  return text.replace(VAR_RE, (whole, name: string) => {
    const v = values[name.toLowerCase()];
    return v != null && v !== '' ? v : whole;
  });
}
