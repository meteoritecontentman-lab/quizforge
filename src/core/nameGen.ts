// Realistic name generation with a hard 500 output ceiling.
// Modes: prefix + random suffix, bulk paste, random realistic, numbered variants.

import type { BotConfig } from '../types';
import { HARD_BOT_LIMIT } from '../types';
import { pick, randInt } from './util';

const FIRST = [
  'Ava', 'Liam', 'Noah', 'Mia', 'Ethan', 'Zoe', 'Kai', 'Leah', 'Owen', 'Nora',
  'Ivan', 'Priya', 'Mateo', 'Sofia', 'Yuki', 'Omar', 'Elena', 'Diego', 'Aisha',
  'Felix', 'Maya', 'Jonas', 'Layla', 'Ravi', 'Chloe', 'Andre', 'Ines', 'Tariq',
  'Hana', 'Luca', 'Amara', 'Niko', 'Sana', 'Theo', 'Ruth', 'Emil', 'Nadia',
  'Kofi', 'Sara', 'Dmitri', 'Mei', 'Hugo', 'Lina', 'Arjun', 'Freya', 'Kenji',
  'Zara', 'Milo', 'Aria', 'Pavel', 'Noor', 'Eli', 'Tamar', 'Rosa', 'Anya',
];

const LAST = [
  'Reyes', 'Chen', 'Okafor', 'Silva', 'Novak', 'Haddad', 'Kim', 'Mendez',
  'Osei', 'Petrov', 'Tanaka', 'Larsen', 'Kaur', 'Moreau', 'Costa', 'Adeyemi',
  'Ibrahim', 'Rossi', 'Nakamura', 'Duarte', 'Kowalski', 'Vargas', 'Sato',
  'Bauer', 'Hughes', 'Marin', 'Sokolov', 'Nair', 'Bianchi', 'Ortiz', 'Fischer',
  'Mensah', 'Ivanov', 'Park', 'Delgado', 'Ahmed', 'Blanc', 'Weber', 'Cruz',
];

const SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomSuffix(len = 4): string {
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += SUFFIX_ALPHABET[randInt(0, SUFFIX_ALPHABET.length - 1)];
  }
  return out;
}

export function realisticName(): string {
  return `${pick(FIRST)}${pick(LAST)}`;
}

export function generateNames(cfg: BotConfig): string[] {
  const count = Math.max(1, Math.min(HARD_BOT_LIMIT, Math.floor(cfg.count)));
  const used = new Set<string>();
  const out: string[] = [];

  const add = (raw: string) => {
    let name = raw.trim().slice(0, 32);
    if (!name) return;
    if (used.has(name)) {
      let i = 2;
      while (used.has(`${name}${i}`)) i += 1;
      name = `${name}${i}`;
    }
    used.add(name);
    out.push(name);
  };

  if (cfg.nameMode === 'paste') {
    for (const n of cfg.customNames) add(n);
    while (out.length < count) add(realisticName());
  } else if (cfg.nameMode === 'prefix') {
    const prefix = (cfg.prefix || 'guest').trim();
    for (let i = 0; i < count; i += 1) add(`${prefix}_${randomSuffix(4)}`);
  } else if (cfg.nameMode === 'numbered') {
    const base = (cfg.prefix || 'bot').trim();
    for (let i = 0; i < count; i += 1) add(`${base}${i + 1}`);
  } else {
    for (let i = 0; i < count; i += 1) add(realisticName());
  }

  return out.slice(0, count);
}

export function parseNameList(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, HARD_BOT_LIMIT);
}
