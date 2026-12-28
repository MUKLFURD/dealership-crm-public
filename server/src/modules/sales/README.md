# sales
The sales library: guides on how to sell that the AI uses in every email of a workspace (Admin > Sales library).
- `builtin.ts`: ready-made guides to the methods of Dale Carnegie, Chris Voss and Grant Cardone, on for every workspace. They are written in our own words. This repository is public and the books are under copyright, so never put passages from a book here.
- An admin can turn guides on or off, change their text, and upload books (PDF, EPUB, .docx, .txt, .md). A changed ready-made guide keeps its own text; an unchanged one follows the code.
- `book-text.ts` takes the words out of a file. The AI from AI settings then reads them part by part in the background and writes a guide of at most 700 words in its own words. Only that guide goes with emails, not the book; the book's text is deleted once it has been read.
- `forEmails()` gives the guides that are on to the `ai` module, which puts them in the prompt after the project's guide. Company-wide rules, the project's guide and the facts win over them.
