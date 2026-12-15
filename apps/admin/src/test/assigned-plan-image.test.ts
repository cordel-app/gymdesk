// #4456 — a Member's Membership Plans row shows the Plan's circular thumbnail left of
// its name when the Plan has an image, and clicking it opens the standard Plan image
// modal with the original image.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assignedPlanImage } from '@/components/assignedPlan/assignedPlanImage';

describe('assignedPlanImage (#4456)', () => {
  it('draws the stored thumbnail and opens the original image', () => {
    expect(assignedPlanImage({
      membership_plan_id: 3, plan_name: 'Gold',
      plan_image_url: 'https://img.test/g.webp', plan_image_thumbnail_url: 'https://img.test/g-thumbnail.webp',
    })).toEqual({ membershipPlanId: 3, name: 'Gold', thumbnailUrl: 'https://img.test/g-thumbnail.webp', imageUrl: 'https://img.test/g.webp' });
  });

  it('falls back to the original image for the thumbnail when none is stored', () => {
    expect(assignedPlanImage({ plan_name: 'Gold', plan_image_url: 'https://img.test/g.webp', plan_image_thumbnail_url: null }))
      .toMatchObject({ thumbnailUrl: 'https://img.test/g.webp', imageUrl: 'https://img.test/g.webp' });
  });

  it('opens the thumbnail when it is the only image the row holds', () => {
    expect(assignedPlanImage({ plan_name: 'Gold', plan_image_thumbnail_url: 'https://img.test/t.webp' }))
      .toMatchObject({ thumbnailUrl: 'https://img.test/t.webp', imageUrl: 'https://img.test/t.webp', membershipPlanId: null });
  });

  it('draws nothing for a Plan with no image', () => {
    expect(assignedPlanImage({ plan_name: 'Gold' })).toBeNull();
    expect(assignedPlanImage({ plan_name: 'Gold', plan_image_url: ' ', plan_image_thumbnail_url: '' })).toBeNull();
  });

  it('opens the one Plan image modal the Plans list uses, from the Member card', () => {
    const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
    expect(read('app/[locale]/plans/page.tsx')).toContain('<PlanImageModal');
    expect(read('components/assignedPlan/AssignedPlanImageViewer.tsx')).toContain('<PlanImageModal');
    const table = read('components/assignedPlan/AssignedPlansTable.tsx');
    expect(table).toContain("scope === 'member' && <AssignedPlanImageViewer");
    expect(table).toContain('const image = assignedPlanImage(row);');
  });
});
