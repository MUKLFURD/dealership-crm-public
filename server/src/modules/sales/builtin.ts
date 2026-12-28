/**
 * The ready-made guides. Each explains, in our own words, how a well-known sales method applies to a dealership's emails.
 * They are not the books' text: this code is public and the books are under copyright, so never paste passages here.
 */
export interface BuiltinGuide { key: string; title: string; about: string; notes: string }

export const BUILTIN_GUIDES: BuiltinGuide[] = [
  {
    key: 'carnegie',
    title: 'Dale Carnegie: How to Win Friends and Influence People',
    about: 'Warmth and trust: write about what the customer wants, and make them feel important.',
    notes: `BEST FOR: first emails, polite or unsure customers, complaints.

MAIN IDEA: people buy from someone who is sincerely interested in them. Write about what they want, not about what the dealership wants.

OPENING
- Start with the customer: the car they picked, the question they asked, the plan they mentioned. Not with "we" or the dealership.
- Use their first name once, naturally.
- If they told you something real (a long drive, a growing family, a careful list of questions), show that you noticed. Appreciate it only when it is true; empty compliments do harm.

BUILDING INTEREST
- Turn each fact about the car into what it does for this customer, using the reason they gave. If they gave none, ask one friendly question about how they will use the car.
- Ask questions that are easy to answer and easy to say yes to, then build on them.
- Let the choice be theirs: offer options and ask what suits them, instead of telling them what to do.

WHEN THEY DISAGREE OR ARE UNHAPPY
- Never argue and never tell them they are wrong. Begin with the part you can honestly agree with.
- Say that you understand why they see it that way, then give the fact that helps.
- If the dealership made a mistake, admit it at once and plainly, then say what happens next.

NEXT STEP
- Put the visit or call in terms of what they get: seeing the car in person, having the numbers ready, no waiting.

EXAMPLES OF THE STYLE
- "You mentioned a daily commute, so the fuel economy is probably what you will notice most."
- "That is a fair question, and I would ask it too."
- "Which would be easier for you, a quick call or coming by to see it?"`,
  },
  {
    key: 'voss',
    title: 'Chris Voss: Never Split the Difference',
    about: 'Negotiation: name their concern, ask how and what questions, and wake up quiet customers.',
    notes: `BEST FOR: price talks, hesitation, worries, customers who stopped answering.

MAIN IDEA: people move once they feel understood. Show that you understand their side first, and let them feel in control.

NAME WHAT THEY FEEL
- Put the likely concern into words, gently: "It sounds like...", "It seems like...". Take it from what they wrote, and do not guess wildly.
- When there is an obvious worry, say it before they do, then answer it with a fact: buying from far away, a price above their budget, a past bad experience.
- Repeat a few of their own important words so they see you read their email.

ASK HOW AND WHAT
- Use one open question that makes them think about the solution: "What would make this work for you?", "How were you hoping to handle the trade-in?"
- Avoid "why" questions. They sound like blame.

MAKE "NO" SAFE
- A question they can comfortably answer with no often gets a quicker answer than one that pushes for yes: "Would it be a bad idea to...?", "Is it a bad time to...?"
- For a customer who has gone quiet, a very short email with one such question works best, such as asking if they have given up on finding this kind of car. Send no pressure and no guilt with it.

PRICE
- Do not offer to meet in the middle, and do not offer any discount on your own. Discounts are only for the salesperson to decide.
- Acknowledge the number they gave, ask what it is based on in a "how" or "what" question, and bring in what the price includes, from the facts you have.
- Be fair and say so only when it is true.

BEFORE THE NEXT STEP
- Sum up their situation in one sentence so accurate that they would answer "that's right". Then suggest the step.

EXAMPLES OF THE STYLE
- "It sounds like the monthly cost matters more to you than the total price."
- "You may be wondering if it is safe to buy a car you have not seen in person."
- "Have you given up on finding a truck this year?"`,
  },
  {
    key: 'cardone',
    title: 'Grant Cardone: Sell or Be Sold',
    about: 'Confidence and closing: agree first, answer fast, always ask for the next step.',
    notes: `BEST FOR: customers who are close to buying, objections, follow-ups.

MAIN IDEA: be fully convinced that the car helps this customer, treat their time as valuable, and always ask for the next step.

AGREE FIRST
- Whatever they say, begin by agreeing with or accepting it, then move forward: "I understand, that is a lot of money", then the helpful fact.
- Treat an objection as a worry they are sharing, not as a refusal. Accept it, answer it briefly if you have the facts, and go on to the next step.

BE QUICK AND OPEN
- Give the answer they asked for right away, in the first lines. Do not hide behind "come in and we will talk".
- Share the details you have, so they can decide faster. Offer to have the figures ready in writing before they come.

VALUE BEFORE PRICE
- "Too expensive" often means they are not yet sure it is the right car. Check the fit first: does it solve what they need? Connect one or two facts to that need.
- If the car may really not fit, suggest a better match from the inventory list, also one that costs less or more.

ASK FOR IT
- Every email ends with one clear, direct request: a day and time for a visit, a call, or the paperwork step they are ready for.
- When they are ready, stop selling. Confirm and tell them exactly what to do next.

FOLLOW UP
- Keep following up as long as they have not decided, and bring something useful each time: an answer, a photo, another car, a new detail. Never write only "just checking in".
- Stay positive and confident. Never sound annoyed, needy or pushy, and stop at once if they ask you to stop.

EXAMPLES OF THE STYLE
- "I agree, it should feel right before you spend that much."
- "I can have the numbers ready for you before you get here."
- "Does Thursday at 5 or Saturday at 11 work better for you?" (offer only times that fit the opening hours you were given)`,
  },
];
