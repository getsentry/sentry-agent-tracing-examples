const BASE_URL = process.env.API_BASE_URL ?? 'https://api.example.com';

export async function getJson(path: string): Promise<unknown> {
  const response = await fetch(`${BASE_URL}${path}`);
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return response.json();
}
