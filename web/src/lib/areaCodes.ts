/**
 * US area code -> state and time zone, for showing where a lead's phone is from and their local time.
 * An area code tells the state reliably; for the few states split across time zones,
 * the zone is set per area code below. Mobile numbers keep their area code when people move, so it's a best guess.
 */
const STATE_CODES: Record<string, string> = {
  AL: '205 251 256 334 659 938', AK: '907', AZ: '480 520 602 623 928', AR: '327 479 501 870',
  CA: '209 213 279 310 323 341 350 369 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 747 760 805 818 820 831 840 858 909 916 925 949 951',
  CO: '303 719 720 970 983', CT: '203 475 860 959', DE: '302', DC: '202 771',
  FL: '239 305 321 324 352 386 407 448 561 645 656 689 727 728 754 772 786 813 850 863 904 941 954',
  GA: '229 404 470 478 678 706 762 770 912 943', HI: '808', ID: '208 986',
  IL: '217 224 309 312 331 447 464 618 630 708 730 773 779 815 847 861 872',
  IN: '219 260 317 463 574 765 812 930', IA: '319 515 563 641 712', KS: '316 620 785 913',
  KY: '270 364 502 606 859', LA: '225 318 337 504 985', ME: '207', MD: '227 240 301 410 443 667',
  MA: '339 351 413 508 617 774 781 857 978', MI: '231 248 269 313 517 586 616 679 734 810 906 947 989',
  MN: '218 320 507 612 651 763 952', MS: '228 601 662 769', MO: '235 314 417 557 573 636 660 816 975',
  MT: '406', NE: '308 402 531', NV: '702 725 775', NH: '603', NJ: '201 551 609 640 732 848 856 862 908 973',
  NM: '505 575', NY: '212 315 329 332 347 363 516 518 585 607 624 631 646 680 716 718 838 845 914 917 929 934',
  NC: '252 336 472 704 743 828 910 919 980 984', ND: '701', OH: '216 220 234 283 326 330 380 419 436 440 513 567 614 740 937',
  OK: '405 539 572 580 918', OR: '458 503 541 971', PA: '215 223 267 272 412 445 484 570 582 610 717 724 814 835 878',
  RI: '401', SC: '803 821 839 843 854 864', SD: '605', TN: '423 615 629 731 865 901 931',
  TX: '210 214 254 281 325 346 361 409 430 432 469 512 682 713 726 737 806 817 830 832 903 915 936 940 945 956 972 979',
  UT: '385 435 801', VT: '802', VA: '276 434 540 571 686 703 757 804 826 948', WA: '206 253 360 425 509 564',
  WV: '304 681', WI: '262 274 353 414 534 608 715 920', WY: '307',
  PR: '787 939', GU: '671', VI: '340', AS: '684', MP: '670',
};

export const STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'Washington DC', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  PR: 'Puerto Rico', GU: 'Guam', VI: 'US Virgin Islands', AS: 'American Samoa', MP: 'Northern Mariana Islands',
};

const E = 'America/New_York', C = 'America/Chicago', M = 'America/Denver', P = 'America/Los_Angeles';
const STATE_TZ: Record<string, string> = {
  AL: C, AK: 'America/Anchorage', AZ: 'America/Phoenix', AR: C, CA: P, CO: M, CT: E, DE: E, DC: E, FL: E, GA: E,
  HI: 'Pacific/Honolulu', ID: M, IL: C, IN: E, IA: C, KS: C, KY: E, LA: C, ME: E, MD: E, MA: E, MI: E, MN: C, MS: C,
  MO: C, MT: M, NE: C, NV: P, NH: E, NJ: E, NM: M, NY: E, NC: E, ND: C, OH: E, OK: C, OR: P, PA: E, RI: E, SC: E,
  SD: C, TN: C, TX: C, UT: M, VT: E, VA: E, WA: P, WV: E, WI: C, WY: M,
  PR: 'America/Puerto_Rico', GU: 'Pacific/Guam', VI: 'America/St_Thomas', AS: 'Pacific/Pago_Pago', MP: 'Pacific/Saipan',
};
/** Area codes in a different zone from the rest of their state. */
const CODE_TZ: Record<string, string> = {
  '850': C, '448': C,       // Florida panhandle
  '915': M,                 // El Paso, Texas
  '219': C,                 // northwest Indiana
  '270': C, '364': C,       // western Kentucky
  '423': E, '865': E,       // east Tennessee
  '308': M,                 // western Nebraska is mostly Mountain
};

const LOOKUP: Record<string, string> = {};
for (const [st, codes] of Object.entries(STATE_CODES)) for (const c of codes.split(' ')) LOOKUP[c] = st;

export function areaInfo(phone: string | null | undefined): { state: string; stateName: string; timeZone: string } | null {
  const digits = phone?.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (!digits || digits.length !== 10) return null;
  const code = digits.slice(0, 3);
  const state = LOOKUP[code];
  if (!state) return null;
  return { state, stateName: STATE_NAMES[state], timeZone: CODE_TZ[code] ?? STATE_TZ[state] };
}

export function timeIn(timeZone: string, now = new Date()) {
  return now.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}
