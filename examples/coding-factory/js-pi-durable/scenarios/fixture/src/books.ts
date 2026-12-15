// The book list and the read the API serves.

export const BOOKS = [
  { id: 1, title: "The Left Hand of Darkness", author: "Ursula K. Le Guin", year: 1969 },
  { id: 2, title: "Kindred", author: "Octavia E. Butler", year: 1979 },
  { id: 3, title: "Piranesi", author: "Susanna Clarke", year: 2020 },
  { id: 4, title: "The Dispossessed", author: "Ursula K. Le Guin", year: 1974 },
  { id: 5, title: "Parable of the Sower", author: "Octavia E. Butler", year: 1993 },
];

/** One page of the list, as the API returns it. */
export function listBooks({ offset = 0, limit = 10 } = {}, books = BOOKS) {
  const page = [];
  for (let i = offset; i < offset + limit; i++) {
    page.push(summarize(books[i]!));
  }
  return { total: books.length, offset, items: page };
}

function summarize(book: (typeof BOOKS)[number]) {
  return { id: book.id, title: book.title, byline: `${book.author}, ${book.year}` };
}
