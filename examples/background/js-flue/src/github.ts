// The two GitHub REST calls the reviewer makes. GitHub Actions sets
// GITHUB_API_URL and GITHUB_REPOSITORY on every runner; the checker points
// GITHUB_API_URL at its GitHub emulator.
const apiUrl = () => (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');

export function repository(): string {
	const repo = process.env.GITHUB_REPOSITORY;
	if (!repo) throw new Error('GITHUB_REPOSITORY is not set (owner/repo of the pull request).');
	return repo;
}

async function github<T>(method: string, path: string, body?: unknown): Promise<T> {
	const token = process.env.GITHUB_TOKEN;
	const response = await fetch(`${apiUrl()}${path}`, {
		method,
		headers: {
			accept: 'application/vnd.github+json',
			'x-github-api-version': '2022-11-28',
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	if (!response.ok) {
		throw new Error(`GitHub ${method} ${path} failed: ${response.status} ${await response.text()}`);
	}
	return (await response.json()) as T;
}

interface PullRequest {
	title: string;
	body: string | null;
	base: { sha: string };
	head: { sha: string };
}

interface Compare {
	files?: Array<{ filename: string; previous_filename?: string; status: string; patch?: string }>;
}

/** The pull request's title, description and unified diff against its base. */
export async function readPullRequest(pr: number) {
	const repo = repository();
	const pull = await github<PullRequest>('GET', `/repos/${repo}/pulls/${pr}`);
	// The compare endpoint is the PR diff (three-dot, against the merge base),
	// and the GitHub emulator implements it with real patches.
	const compare = await github<Compare>('GET', `/repos/${repo}/compare/${pull.base.sha}...${pull.head.sha}`);
	const diff = (compare.files ?? [])
		.map((file) => {
			const from = file.status === 'added' ? '/dev/null' : `a/${file.previous_filename ?? file.filename}`;
			const to = file.status === 'removed' ? '/dev/null' : `b/${file.filename}`;
			return `diff --git a/${file.previous_filename ?? file.filename} b/${file.filename}\n--- ${from}\n+++ ${to}\n${file.patch ?? '(binary or too large to show)'}`;
		})
		.join('\n');
	return { title: pull.title, description: pull.body ?? '', diff };
}

/** Posts the review as a comment on the pull request and returns its URL. */
export async function commentOnPullRequest(pr: number, body: string): Promise<string> {
	const comment = await github<{ html_url: string }>('POST', `/repos/${repository()}/issues/${pr}/comments`, { body });
	return comment.html_url;
}
