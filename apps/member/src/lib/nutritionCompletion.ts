// #1580: which completion actions My Nutrition offers for an item on a date. Pure — the page draws,
// the server (POST /me/nutrition-logs, /me/nutrition-requirement-logs) still enforces the same rules.
export type NutritionItemKind = 'meal' | 'goal' | 'restriction';
export type CompletionLevel = 'partial' | 'done' | undefined;

export interface CompletionActions {
  done: boolean;
  partial: boolean;
  showMarkDone: boolean;
  showPartiallyDone: boolean;
}

// A dietary restriction (#1610) and, since #3489, a meal have a Partially Done state; a goal is
// done or not. A future date offers nothing, and a completed item offers nothing.
export function completionActions(kind: NutritionItemKind, level: CompletionLevel, selectedDate: string, today: string): CompletionActions {
  const done = level === 'done';
  const partial = level === 'partial';
  const open = !done && selectedDate <= today;
  return {
    done,
    partial,
    showMarkDone: open,
    showPartiallyDone: open && !partial && kind !== 'goal',
  };
}

// #4702: the Dietary Restrictions are completed as one section, while each keeps its own level.
// The section is as complete as its least complete restriction, so an untouched one leaves both actions open.
export function sectionLevel(levels: CompletionLevel[]): CompletionLevel {
  if (levels.length === 0 || levels.includes(undefined)) return undefined;
  return levels.includes('partial') ? 'partial' : 'done';
}

// The items a section action still has to log: a level is only ever raised, never lowered.
export function itemsToMark<T extends { id: number }>(items: T[], levelOf: (id: number) => CompletionLevel, target: 'partial' | 'done'): T[] {
  return items.filter((item) => {
    const level = levelOf(item.id);
    return level !== 'done' && level !== target;
  });
}
