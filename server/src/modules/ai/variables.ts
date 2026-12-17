/** {{variables}} in instructions and templates. Names are letters, digits and underscores. */
export const VAR_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** Filled in automatically from the lead, the matched car, the salesperson, the project and its mailbox. */
export const BUILT_IN_VARS: Record<string, string> = {
  first_name: "Customer's first name",
  last_name: "Customer's last name",
  customer_email: "Customer's email",
  customer_phone: "Customer's phone",
  vehicle: 'The vehicle the customer asked about',
  lead_source: 'Where the lead came from',
  car_year: 'Matched car: year',
  car_make: 'Matched car: make',
  car_model: 'Matched car: model',
  car_trim: 'Matched car: trim',
  car_price: 'Matched car: price',
  car_mileage: 'Matched car: mileage',
  car_color: 'Matched car: color',
  stock_number: 'Matched car: stock number',
  salesperson: 'Name of the person sending the email',
  salesperson_email: 'Email of the person sending the email',
  dealership: 'Dealership name',
  project_name: 'Project name',
  address: 'Dealership address',
  website: 'Dealership website',
  sender_name: 'Mailbox sender name',
  sender_email: 'Mailbox email address',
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
