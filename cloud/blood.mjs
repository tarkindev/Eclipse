// Eclipse's rules, written in Blood (the blood folder), as the Worker runs
// them: the same eclipse.wasm the apps have. What the site decides is in
// blood/site.blood. The database, the requests and the cookies are the
// Worker's own, and so are its hashes and Discord's signature (Web Crypto).

import wasm from '../src/core/eclipse.wasm';
import blood from '../src/core/blood.js';
import { Refusal } from './http.mjs';

blood.start(wasm);

/** Ask a rule. One that says no answers with the status and the words, and that refuses the request. */
export function rule(name, ...args) {
  const answer = blood.call(name, ...args);
  if (answer && answer.refuse) throw new Refusal(...answer.refuse);
  return answer;
}

/** Whether a text is written the way an id, a code or a key of that kind is. */
export const is = (kind, text) => blood.call('site.is', kind, text);

/** The changes in the body of a sync, checked: how many, and the list as JSON for the database. */
export function changes(text) {
  const answer = blood.say('site.changes', text);
  const line = answer.indexOf('\n');
  if (answer[0] === '!') throw new Refusal(Number(answer.slice(1, line)), answer.slice(line + 1));
  return { count: Number(answer.slice(0, line)), list: answer.slice(line + 1) };
}
