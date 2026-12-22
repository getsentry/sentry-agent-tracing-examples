// Nitro step bundles can inline a second copy of this module.
declare global {
  var mealbotUsers: Map<string, string> | undefined;
}
const users = (globalThis.mealbotUsers ??= new Map());

export function rememberSlackUser(session: string, user: string | null | undefined) {
  users.delete(session);
  if (user) users.set(session, user);
  if (users.size > 256) users.delete(users.keys().next().value!);
}

export function slackUserId(session: string) {
  return users.get(session);
}
