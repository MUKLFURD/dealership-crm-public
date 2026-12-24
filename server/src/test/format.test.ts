import { describe, expect, it } from 'vitest';
import { draftToHtml, draftToText, htmlToDraft, isFormatted } from '../modules/ai/format.js';
import { cleanEmailHtml } from '../modules/email/html.js';

const DRAFT = `Hi Maria,

Yes, the **2022 Honda Civic** is available for **$21,000**.

## About the car
- **Mileage:** 32,000 miles
- One owner

## Next step
Can you come by **Saturday at 10 AM**?`;

describe('AI draft formatting', () => {
  it('turns the marks into HTML that passes the email cleaner unchanged', () => {
    const html = draftToHtml(DRAFT);
    expect(html).toContain('<b>2022 Honda Civic</b>');
    expect(html).toContain('font-weight:bold;color:#1e3a8a">About the car</div><ul');
    expect(html).toContain('<li><b>Mileage:</b> 32,000 miles</li><li>One owner</li></ul>');
    expect(cleanEmailHtml(html).replace(/<br \/>/g, '<br>')).toBe(html);
  });

  it('gives a plain-text part without marks', () => {
    expect(draftToText(DRAFT)).toBe(DRAFT.replace(/\*\*|## /g, '').replace(/^- /gm, '• '));
  });

  it('goes back to the same marks when the AI is asked to change the email', () => {
    expect(htmlToDraft(draftToHtml(DRAFT))).toBe(DRAFT);
    expect(htmlToDraft('<div>Call <b>me <br>now </b>or <strong>later</strong></div><div><b><br></b></div>')).toBe('Call **me**\n**now** or **later**');
    const steps = 'Steps:\n1. Call us\n2. Visit **today**';
    expect(htmlToDraft(draftToHtml(steps))).toBe(steps);
  });

  it('leaves plain text, stray stars and HTML from the AI alone', () => {
    expect(isFormatted('Hi Sam,\n\nCard ****1234 and ****5678, 5 * 3.\n2024. A good year')).toBe(false);
    expect(draftToText('Hi Sam,\n\nSee you - soon')).toBe('Hi Sam,\n\nSee you - soon');
    expect(draftToHtml('**<img src=x onerror=alert(1)>**')).toBe('<div><b>&lt;img src=x onerror=alert(1)&gt;</b></div>');
  });

  it('keeps items with empty lines between them in one list', () => {
    expect(draftToHtml('1. A\n\n2. B\n\nBye').match(/<ol/g)).toHaveLength(1);
    expect(draftToText('- A\n\n- B\n\nBye')).toBe('• A\n• B\n\nBye');
  });
});
