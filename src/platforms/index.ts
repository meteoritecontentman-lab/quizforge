// Platform registry. Order here is the tab order in the UI.
// Adding a platform: create the adapter file, import it, append to the array.

import type { PlatformAdapter } from './base';
import { KahootAdapter } from './kahoot';
import { BlooketAdapter } from './blooket';
import { QuizletAdapter } from './quizlet';
import { GimkitAdapter } from './gimkit';
import { QuizizzAdapter } from './quizizz';
import { NearpodAdapter } from './nearpod';
import { MentimeterAdapter } from './mentimeter';

export const adapters: PlatformAdapter[] = [
  new KahootAdapter(),
  new BlooketAdapter(),
  new QuizletAdapter(),
  new GimkitAdapter(),
  new QuizizzAdapter(),
  new NearpodAdapter(),
  new MentimeterAdapter(),
];

export const adapterById = new Map(adapters.map((a) => [a.id, a]));

export type { PlatformAdapter } from './base';
