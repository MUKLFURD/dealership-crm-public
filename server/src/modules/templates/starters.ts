/** The default templates a new workspace starts with. Its admin can change them; other workspaces don't see the changes. */
export const STARTER_TEMPLATES = [
  {
    name: 'First reply to a new inquiry', subject: 'Your inquiry about the [year] [car]',
    body: 'Hi [customer first name],\n\nThank you for reaching out about the [year] [car] [trim]. [confirmed availability]\n\nIt has [mileage], [exterior color] outside and [interior color] inside, with the [engine] and [transmission]. The price is [price], and you can see the full listing here: [listing URL]\n\n[verified condition]\n\n[confirmed warranty information]\n\nWould you like to come see it in person? We are at [dealership street address], [dealership city], [dealership state or region]. What day and time works best for you?',
  },
  {
    name: 'Follow up, no answer', subject: 'Following up on the [year] [car]',
    body: 'Hi [customer first name],\n\nI wanted to follow up on your interest in the [year] [car]. Do you have any questions I can answer, about the car, financing or a trade-in?\n\n[confirmed financing options]\n\nYou can reach me here or call us at [dealership phone].',
  },
  {
    name: 'Appointment confirmation', subject: 'See you soon',
    body: 'Hi [customer first name],\n\nThis confirms your visit. We will have the [year] [car] ready for you at [dealership street address], [dealership city]. Reply here or call [dealership phone] if anything changes.',
  },
];
