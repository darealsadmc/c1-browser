// The buttons of Network for what came back. They write a word into the filter field, so a button and what somebody
// types are one filter, and it goes into the trail, the tabs and the kept filters like any other.
import { filterOf, termsOf } from './filter.js';

const WORDS = {
  'status:2xx': '2xx',
  'status:3xx': '3xx',
  'status:4xx': '4xx',
  'status:5xx': '5xx',
  'error:*': 'Net error',
  'status:none': 'No answer',
};
const isOurs = ({ text }) => Object.hasOwn(WORDS, text);

/** The filter without the words of these buttons. */
export const withoutAnswer = (query) =>
  termsOf(query).some(isOurs)
    ? termsOf(query)
        .filter((t) => !isOurs(t))
        .map((t) => t.text)
        .join(' ')
    : query;

/**
 * The buttons: [title, whether it is on, the filter after a press, how many]. `requests` are those that pass the rest
 * of the filter. A code and an error can come together, and then a request counts in both.
 */
export function answerChoices(requests, query) {
  const chosen = termsOf(query).find(isOurs)?.text;
  const rest = withoutAnswer(query);
  return Object.entries(WORDS)
    .map(([word, title]) => {
      const fits = filterOf(word);
      const isOn = word === chosen;
      return [title, isOn, isOn ? rest : `${rest} ${word}`.trim(), requests.filter((i) => fits(i)).length];
    })
    .filter(([, isOn, , n]) => n || isOn);
}
