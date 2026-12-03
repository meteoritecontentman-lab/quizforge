// Quizizz adapter.
//
// Verified extraction surface (gbaranski/quizizz-cheat, 2024–2026):
//   GET https://quizizz.com/_api/main/game/{roomHash}
//     -> { data: { questions: [{ _id, structure: {
//            query: { text, answer },
//            options: [{ text }],
//            answer: number | number[]       // actualIndex, 0-based
//        }}]}}
//
// The roomHash is the internal game id, not the short join code shown to
// students. The student client stores it at game.data.roomHash. Without a
// joined client the PIN→hash mapping is not public, so resolved PINs often
// return no questions; extraction works when the hash is supplied directly.
//
// Join/answer REST templates below are best-effort against the `_api` surface;
// Quizizz actually drives live play over a socket namespace, which this
// browser-only build does not decode. Reverse-engineered: breaks on updates.

import type { Capabilities, GameInfo, Question } from '../types';
import { SpecAdapter, basicGame } from './specAdapter';

const CAPS: Capabilities = {
  join: true,
  extract: true,
  // Join/answer REST templates are best-effort; no automatic question stream is
  // decoded, so the engine will not auto-answer. Manual broadcast still works.
  autoAnswer: false,
  manualAnswer: true,
  lag: true,
  cosmetic: false,
  scoreHack: false,
  typedAnswers: true,
  imageQuestions: true,
};

function quizizzQuestions(raw: any): Question[] {
  const arr: any[] = Array.isArray(raw?.data?.questions)
    ? raw.data.questions
    : Array.isArray(raw?.questions)
      ? raw.questions
      : [];
  return arr.map((q, i) => {
    const structure = q?.structure ?? q;
    const options: any[] = Array.isArray(structure?.options) ? structure.options : [];
    const answer = structure?.answer ?? structure?.query?.answer;
    let correct: number[] = [];
    if (Array.isArray(answer)) {
      correct = answer.filter((n: unknown) => typeof n === 'number') as number[];
    } else if (typeof answer === 'number') {
      correct = [answer];
    }
    return {
      index: i,
      total: arr.length,
      text: String(structure?.query?.text ?? structure?.query?.answer ?? q?.question ?? `Question ${i + 1}`),
      type: 'quiz' as const,
      choices: options.map((o: any, oi: number) => ({
        id: oi,
        text: String(o?.text ?? o?.answer ?? `Choice ${oi + 1}`),
      })),
      correct,
      confidence: correct.length > 0 ? 0.97 : 0,
    };
  });
}

export class QuizizzAdapter extends SpecAdapter {
  constructor() {
    super({
      id: 'quizizz',
      name: 'Quizizz',
      color: '#f97316',
      origin: 'https://quizizz.com',
      caps: CAPS,
      notes:
        'Real extraction via GET /_api/main/game/{roomHash} (structure.options + structure.answer). The short PIN maps to an internal roomHash inside a joined client, so PIN-only resolves are unreliable. Live play uses an undecoded socket namespace; join/answer REST is best-effort and auto-answer is off.',
      resolveUrls: [
        (pin) => `https://quizizz.com/_api/main/game/${encodeURIComponent(pin)}`,
        (pin) => `https://quizizz.com/_api/quiz/game/${encodeURIComponent(pin)}`,
      ],
      parseGame: (raw, pin) => {
        const questions = quizizzQuestions(raw);
        return {
          ...basicGame(raw, pin),
          title: String(raw?.data?.quiz?.title ?? raw?.data?.title ?? raw?.title ?? `Quizizz ${pin}`),
          questionCount: questions.length,
          questions,
        } as GameInfo;
      },
      joinUrl: () => 'https://quizizz.com/_api/join',
      joinBody: (pin, name) => ({ pin, name }),
      answerUrl: () => 'https://quizizz.com/_api/answer',
      answerBody: (pin, name, value) => ({ pin, name, answer: value }),
      playersUrl: (pin) => `https://quizizz.com/_api/players?pin=${encodeURIComponent(pin)}`,
      leaveUrl: () => 'https://quizizz.com/_api/leave',
      leaveBody: (pin, name) => ({ pin, name }),
    });
  }
}
