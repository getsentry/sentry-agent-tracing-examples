import { retry } from './retry';

const BASE_URL = process.env.API_BASE_URL ?? 'https://api.example.com';

export async function getJson(path: string): Promise<unknown> {
  return retry(
    async () => {
      const response = await fetch(`${BASE_URL}${path}`);
      return response.json();
    },
    { attempts: 3, delayMs: 250 },
  );
}
