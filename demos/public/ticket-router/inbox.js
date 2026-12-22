const TRACE_DELAY = 65_000;

const list = document.querySelector("nav");
const open = document.querySelector(".open");
const spoken = document.querySelector("[role=status]");
const fill = (id) => document.querySelector(id).content.cloneNode(true).firstElementChild;

const threads = new Map();
for (const [name, email] of Object.entries(await loadEmails())) {
  const row = fill("#row");
  row.href = `#${name}`;
  row.querySelector(".subject").textContent = email.subject;
  row.querySelector(".snippet").textContent = email.body;
  list.append(row);

  const thread = fill("#thread");
  thread.querySelector("h2").textContent = email.subject;
  thread.querySelector(".body").textContent = email.body;
  thread.querySelector(".send .note").textContent = email.expect;
  thread.querySelector("button").addEventListener("click", () => send(name));
  open.append(thread);
  threads.set(name, { row, thread });
}
addEventListener("hashchange", pick);
pick();

/** Opens the email named in the address, so a link can point at one. */
function pick() {
  const name = threads.has(location.hash.slice(1)) ? location.hash.slice(1) : threads.keys().next().value;
  for (const [each, { row, thread, finished }] of threads) {
    if (each === name && thread.hidden) thread.style.setProperty("--waited", performance.now() - finished);
    thread.hidden = each !== name;
    if (each === name) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
}

async function loadEmails() {
  try {
    return await (await fetch("emails.json")).json();
  } catch {
    open.innerHTML = "<article><h2>The emails did not load</h2><p class=body>Reload the page to try again.</p></article>";
    return {};
  }
}

async function send(name) {
  const { row, thread } = threads.get(name);
  const button = thread.querySelector("button");
  if (button.ariaDisabled) return;
  const note = thread.querySelector(".send .note");
  const started = performance.now();
  const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;

  button.ariaDisabled = "true"; // Unlike `disabled`, this keeps keyboard focus on the button.
  button.textContent = "Sending";
  row.querySelector(".team").textContent = "";
  thread.querySelector(".steps").hidden = true;
  thread.querySelector(".trace").hidden = true;
  const clock = setInterval(() => {
    const slow = performance.now() - started > 3000 ? ". The first email after a quiet spell also starts the app." : "";
    note.textContent = seconds() + slow;
  }, 100);

  let run;
  try {
    const response = await fetch("/api/ticket-router", { method: "POST", body: JSON.stringify({ email: name }) });
    run = await response.json();
  } catch {
    // An expired Okta session redirects the request to another site, which the browser blocks.
    run = { error: "No answer from the demo", help: "Check your connection and send it again. If that fails, reload the page to sign in." };
  }
  clearInterval(clock);
  button.ariaDisabled = null;
  button.textContent = "Send again";
  button.classList.add("second");
  note.textContent = run.error ? "" : `Answered in ${seconds()}`;

  const steps = run.error ? failure(run) : describe(run);
  if (!run.error) row.querySelector(".team").textContent = run.department ?? "No team";
  thread.querySelector(".steps").replaceChildren(...steps);
  thread.querySelector(".steps").hidden = false;
  const parts = steps.flatMap((step) => [...step.children].map((part) => part.textContent));
  spoken.textContent = [row.querySelector(".subject").textContent, ...parts].join(". ");
  if (run.traceUrl) linkTrace(name, run.traceUrl);
}

function describe({ department, reply, score }) {
  if (department === null) {
    return [
      step(0, "Not a question for the store"),
      step(1, "Fixed reply, no agent ran", reply),
    ];
  }
  return [
    step(0, `Sent to ${department}`),
    step(1, `The ${department} agent replied`, reply),
    step(2, `Reply scored ${score} out of 2`),
  ];
}

function failure({ error, help = "The trace shows where." }) {
  const item = step(0, error, help);
  item.className = "fault";
  return [item];
}

function step(index, title, text) {
  const item = document.createElement("li");
  item.style.setProperty("--step", index);
  item.append(Object.assign(document.createElement("strong"), { textContent: title }));
  if (text) item.append(Object.assign(document.createElement("p"), { textContent: text }));
  return item;
}

function linkTrace(name, url) {
  const email = threads.get(name);
  const trace = email.thread.querySelector(".trace");
  email.finished = performance.now();
  email.thread.style.setProperty("--waited", 0);
  const link = trace.querySelector("a");
  const note = trace.querySelector(".note");
  link.href = url;
  note.textContent = "Sentry needs about a minute to show it.";
  trace.hidden = false;
  setTimeout(() => {
    if (link.href === url) note.textContent = "It should be ready now.";
  }, TRACE_DELAY);
}
