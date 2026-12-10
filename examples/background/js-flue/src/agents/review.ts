'use agent';

// `flue run` loads only this module and what it imports, never app.ts, so
// Sentry and the model provider are set up from here.
import '../instrument.ts';
import '../openrouter.ts';

import { useModel, useSubagent, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { commentOnPullRequest, readPullRequest, repository } from '../github.ts';

// Delegate agents stay unexported: every exported capitalized function in a
// 'use agent' module registers as a top-level agent.
function CorrectnessReviewer() {
	return (
		'You review a unified diff for correctness. The full diff arrives in your task message. ' +
		'Report only real defects: logic errors, off-by-one mistakes, dropped error handling, ' +
		'unhandled edge cases, and unintended behavior changes. For each finding give the file, ' +
		'the relevant added line, and why it is wrong. Reply with a Markdown bullet list, or ' +
		'"No correctness issues found." when the diff is clean.'
	);
}

function StyleReviewer() {
	return (
		'You review a unified diff for style and maintainability. The full diff arrives in your ' +
		'task message. Flag naming problems, outdated constructs, dead code, inconsistent ' +
		'formatting, and missing clarity, never correctness bugs. For each finding give the file, ' +
		'the relevant added line, and a concrete suggestion. Reply with a Markdown bullet list, or ' +
		'"No style issues found." when the diff is clean.'
	);
}

const REVIEWER_MODEL = 'openrouter/openai/gpt-5.6-luna';

/** The pull request this run reviews, from the workflow's event. The model never picks it. */
function pullRequestNumber(): number {
	const pr = Number(process.env.PR_NUMBER);
	if (!Number.isInteger(pr) || pr <= 0) throw new Error('PR_NUMBER is not set to a pull request number.');
	return pr;
}

export function ReviewLead() {
	const pr = pullRequestNumber();
	useModel('openrouter/x-ai/grok-4.5', { thinkingLevel: 'low' });

	useSubagent({
		name: 'correctness-reviewer',
		description: 'Reviews a unified diff for logic errors, edge cases, and behavioral regressions.',
		agent: CorrectnessReviewer,
		model: REVIEWER_MODEL,
	});

	useSubagent({
		name: 'style-reviewer',
		description: 'Reviews a unified diff for naming, clarity, dead code, and consistency.',
		agent: StyleReviewer,
		model: REVIEWER_MODEL,
	});

	useTool({
		name: 'read_pull_request',
		description: 'Read the pull request under review: its title, description, and unified diff.',
		async run() {
			const pull = await readPullRequest(pr);
			return `Title: ${pull.title}\n\nDescription:\n${pull.description || '(none)'}\n\nDiff:\n${pull.diff}`;
		},
	});

	useTool({
		name: 'post_review',
		description: 'Publish the finished review as a comment on the pull request under review. Call exactly once.',
		input: v.object({ review: v.string() }),
		async run({ data }) {
			const url = await commentOnPullRequest(pr, data.review);
			return `Review posted: ${url}`;
		},
	});

	return `You are the lead reviewer of pull request #${pr} in ${repository()}. Work through these steps in order:

1. Read the pull request with the read_pull_request tool.
2. Delegate two review passes: one task to correctness-reviewer, one task to style-reviewer.
   Issue both tasks in a single batch so they run in parallel, and include the complete diff
   text in each task message. Subagents cannot see this conversation.
3. Synthesize both reports into one review: a one-line verdict, then the findings ordered by
   severity, correctness before style.
4. Publish the review with the post_review tool, exactly once. If publishing fails, do not
   retry; say why in your final reply.

Finish by replying with the verdict line only.`;
}

// The agent's durable identity, which Flue also reports as gen_ai.agent.name.
ReviewLead.agentName = 'review-lead';
