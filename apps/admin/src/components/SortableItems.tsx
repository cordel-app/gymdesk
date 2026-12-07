'use client';

import React from 'react';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, rectSortingStrategy, useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { treeDragHandleStyle } from '@/components/workoutChrome';
import { moveId } from '@/lib/displayOrder';

/**
 * #3989 / #3990: drag-and-drop ordering of a section's rows (Plans, Products),
 * one context for the card grid and the list alike. Presentation only: it
 * reports the new order of the ids it was handed and the page persists it
 * (`PUT /membership-plans/order`, `PUT /products/order`).
 */
export function SortableItems({ ids, layout, onReorder, children }: {
  ids: number[];
  layout: 'grid' | 'list';
  onReorder: (orderedIds: number[]) => void;
  children: React.ReactNode;
}) {
  const sensors = useSensors(
    // A small distance, so a click on the handle is never a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  function onDragEnd(e: DragEndEvent) {
    if (!e.over) return;
    const next = moveId(ids, Number(e.active.id), Number(e.over.id));
    if (next) onReorder(next);
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={layout === 'grid' ? rectSortingStrategy : verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

/**
 * One draggable row. `children` receives the dotted grip, or `null` when the
 * order cannot be changed (another column sorts the list, or the user cannot
 * write), so the page places it beside the row's thumbnail.
 */
export function SortableItem({ id, enabled, label, style, children }: {
  id: number;
  enabled: boolean;
  label: string;
  style?: React.CSSProperties;
  children: (handle: React.ReactNode) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled: !enabled });
  const handle = enabled ? (
    <span
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      role="button"
      aria-label={label}
      title={label}
      onClick={(e) => e.stopPropagation()}
      style={{ ...treeDragHandleStyle, display: 'inline-flex', alignItems: 'center' }}
    >
      ⠿
    </span>
  ) : null;
  return (
    <div
      ref={setNodeRef}
      style={{
        ...style,
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : undefined,
        position: 'relative',
        zIndex: isDragging ? 1 : undefined,
      }}
    >
      {children(handle)}
    </div>
  );
}
