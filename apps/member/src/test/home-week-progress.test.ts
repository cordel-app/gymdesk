import { describe, expect, it } from 'vitest';
import { homeDonuts, type SectionWeekProgress } from '../lib/homeWeekProgress';

const answer = (percent: number, plan_in_week?: boolean): SectionWeekProgress =>
  ({ week: { completed: 0, total: 0, percent }, plan_in_week });
const on = () => true;
type Progress = Parameters<typeof homeDonuts>[0];
const homeWeekDonuts = (weeks: Omit<Progress, 'goals'>, flagOn: (k: string) => boolean) => homeDonuts({ ...weeks, goals: null }, flagOn);
const sections = (donuts: ReturnType<typeof homeDonuts>) => donuts.map((d) => [d.section, d.percent]);

describe('homeDonuts, weekly sections (#4762)', () => {
  it('shows one donut per section with a plan in force, each with its own week figure', () => {
    expect(sections(homeWeekDonuts({ training: answer(40, true), nutrition: answer(75, true) }, on)))
      .toEqual([['training', 40], ['nutrition', 75]]);
  });

  it('leaves out a section with no plan in force, even when its rolling week has a figure', () => {
    expect(sections(homeWeekDonuts({ training: answer(40, false), nutrition: answer(75, true) }, on))).toEqual([['nutrition', 75]]);
    expect(homeWeekDonuts({ training: answer(40, false), nutrition: answer(75, false) }, on)).toEqual([]);
  });

  it('shows a plan in force with nothing done as 0 %', () => {
    expect(sections(homeWeekDonuts({ training: answer(0, true), nutrition: null }, on))).toEqual([['training', 0]]);
  });

  it('shows nothing for a read that failed or an answer with no plan_in_week', () => {
    expect(homeWeekDonuts({ training: null, nutrition: answer(75) }, on)).toEqual([]);
  });

  it('hides a section any of whose flags is off', () => {
    const both = { training: answer(40, true), nutrition: answer(75, true) };
    for (const off of ['training.training_plans', 'member_web.my_products.plan']) {
      expect(sections(homeWeekDonuts(both, (k) => k !== off))).toEqual([['nutrition', 75]]);
    }
    for (const off of ['nutrition.nutrition_plans', 'member_web.my_nutrition']) {
      expect(sections(homeWeekDonuts(both, (k) => k !== off))).toEqual([['training', 40]]);
    }
  });
});

describe('homeDonuts, My Goals (#4810)', () => {
  const weeks = { training: answer(40, true), nutrition: answer(75, true) };

  it('adds the overall figure last, and only the plan sections are weekly', () => {
    const donuts = homeDonuts({ ...weeks, goals: { overall_progress: 62.5 } }, on);
    expect(donuts.map((d) => [d.section, d.percent, d.weekly]))
      .toEqual([['training', 40, true], ['nutrition', 75, true], ['goals', 62.5, false]]);
  });

  it('shows with no plan at all, and at 0 %', () => {
    expect(sections(homeDonuts({ training: null, nutrition: null, goals: { overall_progress: 0 } }, on))).toEqual([['goals', 0]]);
  });

  it('is left out with no figure, a failed read or an older answer', () => {
    for (const goals of [{ overall_progress: null }, null, {}]) {
      expect(sections(homeDonuts({ ...weeks, goals }, on))).toEqual([['training', 40], ['nutrition', 75]]);
    }
  });

  it('is left out when either of its flags is off', () => {
    for (const off of ['nutrition.personal_goals', 'member_web.my_goals']) {
      expect(sections(homeDonuts({ ...weeks, goals: { overall_progress: 50 } }, (k) => k !== off))).toEqual([['training', 40], ['nutrition', 75]]);
    }
  });
});
