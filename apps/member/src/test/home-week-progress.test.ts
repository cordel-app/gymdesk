import { describe, expect, it } from 'vitest';
import { homeWeekDonuts, type SectionWeekProgress } from '../lib/homeWeekProgress';

const answer = (percent: number, plan_in_week?: boolean): SectionWeekProgress =>
  ({ week: { completed: 0, total: 0, percent }, plan_in_week });
const on = () => true;
const sections = (donuts: ReturnType<typeof homeWeekDonuts>) => donuts.map((d) => [d.section, d.percent]);

describe('homeWeekDonuts (#4762)', () => {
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
