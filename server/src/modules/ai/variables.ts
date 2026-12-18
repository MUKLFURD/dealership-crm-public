/**
 * [bracket variables] in instructions, guides, templates and signatures, e.g. [customer first name].
 * They are filled in before the AI sees the text. Old {{snake_case}} names still work as aliases.
 */

export interface VariableDef { name: string; group: string; description: string }

const G = { biz: 'Business and salesperson', cust: 'Customer and inquiry', car: 'Vehicle', pol: 'Business policies and financing' };

export const VARIABLES: VariableDef[] = [
  { name: 'salesperson name', group: G.biz, description: "Sender name from the project's mailbox (else the user sending)" },
  { name: 'salesperson title', group: G.biz, description: 'Their title (Admin, Members)' },
  { name: 'salesperson email', group: G.biz, description: "The project's mailbox email (else the user's)" },
  { name: 'dealership name', group: G.biz, description: 'Project, General' },
  { name: 'dealership phone', group: G.biz, description: 'Project, General' },
  { name: 'dealership website', group: G.biz, description: 'Project, General' },
  { name: 'dealership street address', group: G.biz, description: 'Project, General' },
  { name: 'dealership city', group: G.biz, description: 'Project, General' },
  { name: 'dealership state or region', group: G.biz, description: 'Project, General' },
  { name: 'dealership postal code', group: G.biz, description: 'Project, General' },
  { name: 'dealership country', group: G.biz, description: 'Project, General' },
  { name: 'email disclaimer', group: G.biz, description: 'Project, General' },

  { name: 'customer first name', group: G.cust, description: 'From the lead' },
  { name: 'customer full name', group: G.cust, description: 'From the lead' },
  { name: 'customer email', group: G.cust, description: 'From the lead' },
  { name: 'customer location', group: G.cust, description: "State from the phone's area code" },
  { name: 'customer destination postal code', group: G.cust, description: 'ZIP from the web form, or typed on the lead' },
  { name: 'customer message', group: G.cust, description: 'What they wrote in their latest inquiry' },
  { name: 'conversation history', group: G.cust, description: 'The emails so far' },

  { name: 'year', group: G.car, description: 'Matched car' },
  { name: 'car', group: G.car, description: 'Make and model (or what the customer asked for)' },
  { name: 'trim', group: G.car, description: 'Matched car' },
  { name: 'price', group: G.car, description: 'Matched car' },
  { name: 'listing URL', group: G.car, description: 'Matched car' },
  { name: 'stock number', group: G.car, description: 'Matched car' },
  { name: 'VIN', group: G.car, description: 'Matched car' },
  { name: 'mileage', group: G.car, description: 'Matched car' },
  { name: 'exterior color', group: G.car, description: 'Matched car' },
  { name: 'interior color', group: G.car, description: 'Matched car' },
  { name: 'engine', group: G.car, description: 'Matched car' },
  { name: 'transmission', group: G.car, description: 'Matched car' },
  { name: 'drivetrain', group: G.car, description: 'Matched car' },
  { name: 'vehicle location', group: G.car, description: 'Matched car' },
  { name: 'confirmed availability', group: G.car, description: "From the car's Available box" },
  { name: 'verified condition', group: G.car, description: 'Matched car' },
  { name: 'verified vehicle history', group: G.car, description: 'Matched car' },
  { name: 'verified vehicle details', group: G.car, description: 'Matched car' },
  { name: 'confirmed warranty information', group: G.car, description: 'Matched car' },

  { name: 'confirmed shipping policy', group: G.pol, description: 'Project, Policies' },
  { name: 'confirmed trade-in policy', group: G.pol, description: 'Project, Policies' },
  { name: 'confirmed financing options', group: G.pol, description: 'Project, Policies' },
  { name: 'confirmed outside financing policy', group: G.pol, description: 'Project, Policies' },
  { name: 'confirmed in-house financing policy', group: G.pol, description: 'Project, Policies' },
  { name: 'minimum down payment', group: G.pol, description: 'Project, Policies' },
  { name: 'financing term options', group: G.pol, description: 'Project, Policies' },
  { name: 'financing APR', group: G.pol, description: 'Project, Policies' },
  { name: 'confirmed financing conditions', group: G.pol, description: 'Project, Policies' },
  { name: 'additional confirmed business policies', group: G.pol, description: 'Project, Policies' },
  { name: 'confirmed business policies', group: G.pol, description: 'All the policies above together' },
];

/** Lower-case, single-spaced key for a variable name. */
export const varKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const KNOWN = new Map(VARIABLES.map((v) => [varKey(v.name), v.name]));

/** Old {{snake_case}} names and what they mean now. */
export const ALIASES: Record<string, string> = {
  first_name: 'customer first name', customer_email: 'customer email', vehicle: 'car',
  salesperson: 'salesperson name', salesperson_email: 'salesperson email', dealership: 'dealership name',
  website: 'dealership website', car_year: 'year', car_trim: 'trim', car_price: 'price', car_mileage: 'mileage',
  car_color: 'exterior color', stock_number: 'stock number', sender_email: 'salesperson email',
};
/** Old names with no bracket version; still filled. */
export const EXTRA_KEYS = ['last_name', 'customer_phone', 'lead_source', 'car_make', 'car_model', 'project_name', 'address', 'sender_name'] as const;

const BRACKET_RE = /\[([A-Za-z][A-Za-z0-9 \-]{0,60})\]/g;
const CURLY_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/**
 * Fills known variables that have a value. A known one with no value is left as [its name] (an old {{alias}} becomes
 * its bracket name) so the AI can write around it. Brackets that aren't variables, like [1], are left alone.
 */
export function fillVariables(text: string, values: Record<string, string>): string {
  const get = (k: string) => values[varKey(k)];
  return text
    .replace(CURLY_RE, (whole, raw: string) => {
      const name = raw.toLowerCase();
      const target = ALIASES[name];
      if (target) return get(target) || `[${KNOWN.get(target)}]`;
      const v = values[name];
      return v ? v : whole;
    })
    .replace(BRACKET_RE, (whole, raw: string) => {
      const key = varKey(raw);
      if (!KNOWN.has(key)) return whole;
      return get(key) || whole;
    });
}

/** Known [variables] still left in a text. */
export function leftoverVariables(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(BRACKET_RE)) if (KNOWN.has(varKey(m[1]))) out.add(KNOWN.get(varKey(m[1]))!);
  return [...out];
}
