/**
 * Slack Web API base URL for the channel and for this app's own Slack calls.
 * SLACK_API_BASE_URL points them at a local Slack emulator; unset means
 * https://slack.com/api/.
 */
export const slackApi = process.env.SLACK_API_BASE_URL
  ? { apiBaseUrl: new URL("/api/", process.env.SLACK_API_BASE_URL).href }
  : undefined;
