const emails = await (await fetch("/emails.json")).json();
const inbox = document.querySelector("#inbox");
const result = document.querySelector("#result");
const template = document.querySelector("#email");

for (const [name, { subject, body, expect }] of Object.entries(emails)) {
  const email = template.content.cloneNode(true);
  email.querySelector("h2").textContent = subject;
  email.querySelector(".body").textContent = body;
  email.querySelector(".expect").textContent = expect;
  const button = email.querySelector("button");
  button.setAttribute("aria-label", `Send "${subject}"`);
  button.addEventListener("click", () => send(name, button));
  inbox.append(email);
}

async function send(name, button) {
  const buttons = inbox.querySelectorAll("button");
  for (const each of buttons) each.disabled = true;
  button.textContent = "Sending";
  show([["Status", "Waiting for the agent. The first email after a quiet spell also starts the app."]]);
  try {
    const response = await fetch("/api/ticket-router", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: name }),
    });
    const run = response.headers.get("content-type")?.includes("json") ? await response.json() : null;
    if (!run) show([["Status", "The app did not start. Try again in a minute."]], undefined, true);
    else if (run.error) show([["Status", `${run.error}. The trace shows where.`]], run.traceUrl, true);
    else show(describe(run), run.traceUrl);
  } catch {
    // An expired Okta session redirects the request to another site, which the browser blocks.
    show([["Status", "No answer from the demo. Reload the page to sign in again."]], undefined, true);
  } finally {
    for (const each of buttons) each.disabled = false;
    button.textContent = "Send";
  }
}

function describe({ ticketId, department, reply, score }) {
  return [
    ["Ticket", ticketId],
    ["Sent to", department ?? "Nobody. The store can't help with this one."],
    ["Reply", reply],
    ...(score === null ? [] : [["Reply score", `${score} out of 2`]]),
  ];
}

function show(rows, traceUrl, failed = false) {
  const list = document.createElement("dl");
  for (const [term, detail] of rows) {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = term;
    dd.textContent = detail;
    if (failed) dd.className = "fault";
    list.append(dt, dd);
  }
  result.replaceChildren(list);
  if (traceUrl) {
    const link = document.createElement("a");
    Object.assign(link, { className: "trace", href: traceUrl, target: "_blank", rel: "noreferrer" });
    link.textContent = "View this trace in Sentry";
    const wait = document.createElement("p");
    wait.className = "wait";
    wait.textContent = "Sentry shows a trace about a minute after the run.";
    result.append(link, wait);
  }
  result.hidden = false;
}
