'use client';

/**
 * #4828 stage 3 — the layout the read-only Supplier card and its form share: sections, grid, order
 * and labels. Each half supplies only what goes in a field's cell.
 */
import React from 'react';
import { useTranslations } from 'next-intl';
import { CardSection } from '@/components/CardSection';
import { formFieldLabelStyle } from '@/components/formChrome';
import { SUPPLIER_SECTIONS, type SupplierField } from './supplierProfile';

export function SupplierLayout({ renderField, idPrefix }: {
  renderField: (field: SupplierField) => React.ReactNode;
  /** Set by the form: labels its controls and marks the required ones. */
  idPrefix?: string;
}) {
  const t = useTranslations('suppliers_page');
  return (
    <>
      {SUPPLIER_SECTIONS.map((section, i) => (
        <CardSection key={section.titleKey} label={t(section.titleKey as never)} first={i === 0}>
          <div style={gridStyle}>
            {section.fields.map((field) => (
              <div key={field.key} style={field.fullWidth ? { gridColumn: '1 / -1' } : { minWidth: 0 }}>
                {idPrefix
                  ? <label style={formFieldLabelStyle} htmlFor={`${idPrefix}-${field.key}`}>{t(field.labelKey as never)}{field.required ? ' *' : ''}</label>
                  : <div style={formFieldLabelStyle}>{t(field.labelKey as never)}</div>}
                {renderField(field)}
              </div>
            ))}
          </div>
        </CardSection>
      ))}
    </>
  );
}

const gridStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(220px, 100%), 1fr))', gap: 14,
};
