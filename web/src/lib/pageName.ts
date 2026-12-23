const APP_NAME = 'Dealership CRM';

/** Start of the address and the name the menu gives that page. The first match wins, so longer addresses come first. */
const PAGES = [
  ['/leads', 'Leads'],
  ['/mail', 'Mail'],
  ['/calls', 'Calls'],
  ['/projects/', 'Project settings'],
  ['/projects', 'All projects'],
  ['/helper', 'AI helper'],
  ['/not-in-leads', 'Not in leads'],
  ['/attention', 'Needs attention'],
  // links in the menu for users, tabs in Admin for admins
  ['/admin/contacts', 'Contacts'],
  ['/admin/library', 'Car library'],
  ['/contacts', 'Contacts'],
  ['/library', 'Car library'],
  ['/admin', 'Admin'],
] as const;

/** The name shown on the browser tab for an address in the app. */
export function pageName(pathname: string): string {
  return PAGES.find(([start]) => pathname.startsWith(start))?.[1] ?? APP_NAME;
}
