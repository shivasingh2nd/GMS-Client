import { toUpperAlpha } from '../../shared/uppercase-input.directive';

export type ImportField = 'consumerNumber' | 'name' | 'fatherName' | 'phone' | 'address';

export interface ImportFieldSpec {
  field: ImportField;
  label: string;
  required: boolean;
}

export const IMPORT_FIELDS: ImportFieldSpec[] = [
  { field: 'consumerNumber', label: 'Consumer number', required: true },
  { field: 'name', label: 'Name', required: true },
  { field: 'fatherName', label: 'Father name', required: false },
  { field: 'phone', label: 'Phone', required: false },
  { field: 'address', label: 'Address', required: false },
];

/** Headers seen in real sheets, normalized the same way as incoming headers. */
const FIELD_ALIASES: Record<ImportField, string[]> = {
  consumerNumber: [
    'cono',
    'conumber',
    'consumerno',
    'consumernumber',
    'consumer',
    'custno',
    'customerno',
    'customernumber',
    'cnno',
  ],
  name: ['name', 'consumername', 'customername'],
  fatherName: [
    'fh',
    'fhname',
    'father',
    'fathername',
    'fatherhusband',
    'fatherhusbandname',
    'husbandname',
    'guardian',
    'guardianname',
    'careof',
  ],
  phone: [
    'mobileno',
    'mobile',
    'mobilenumber',
    'phone',
    'phoneno',
    'phonenumber',
    'contact',
    'contactno',
  ],
  address: ['address', 'addr', 'village', 'location'],
};

/** Columns we never import and never ask about. */
const IGNORED_HEADERS = [
  'sl',
  'slno',
  'sno',
  'srno',
  'sr',
  'serial',
  'serialno',
  'status',
  'adhar',
  'adharno',
  'adharnumber',
  'aadhar',
  'aadharno',
  'aadharnumber',
  'aadhaar',
  'aadhaarno',
  'aadhaarnumber',
  'uid',
];

export type ImportColumnMapping = Record<ImportField, string | null>;

export interface ParsedSheet {
  headers: string[];
  rows: string[][];
}

export type ImportRowStatus = 'ready' | 'duplicate' | 'invalid';

export interface ImportRow {
  key: string;
  sheetRow: number;
  consumerNumber: string;
  name: string;
  fatherName: string;
  phone: string;
  address: string;
  status: ImportRowStatus;
  issue: string;
}

export function normalizeHeader(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function isIgnoredHeader(header: string): boolean {
  return IGNORED_HEADERS.includes(normalizeHeader(header));
}

export function emptyMapping(): ImportColumnMapping {
  return {
    consumerNumber: null,
    name: null,
    fatherName: null,
    phone: null,
    address: null,
  };
}

/** Matches headers to fields by exact alias, so "F/H" never steals the "Name" column. */
export function autoMapColumns(headers: string[]): ImportColumnMapping {
  const mapping = emptyMapping();
  const used = new Set<string>();

  for (const header of headers) {
    const normalized = normalizeHeader(header);
    if (!normalized || used.has(header) || isIgnoredHeader(header)) continue;

    for (const { field } of IMPORT_FIELDS) {
      if (mapping[field]) continue;
      if (!FIELD_ALIASES[field].includes(normalized)) continue;
      mapping[field] = header;
      used.add(header);
      break;
    }
  }

  return mapping;
}

/** Headers still free to assign, plus the one already chosen for this field. */
export function availableHeaders(
  headers: string[],
  mapping: ImportColumnMapping,
  field: ImportField,
): string[] {
  const taken = new Set(
    IMPORT_FIELDS.filter((spec) => spec.field !== field)
      .map((spec) => mapping[spec.field])
      .filter((header): header is string => !!header),
  );
  return headers.filter((header) => !taken.has(header));
}

function cell(row: string[], headers: string[], header: string | null): string {
  if (!header) return '';
  const index = headers.indexOf(header);
  if (index < 0) return '';
  return String(row[index] ?? '').trim();
}

export function buildImportRows(sheet: ParsedSheet, mapping: ImportColumnMapping): ImportRow[] {
  const seen = new Set<string>();

  return sheet.rows
    .map((row, index) => {
      const consumerNumber = toUpperAlpha(cell(row, sheet.headers, mapping.consumerNumber));
      const name = toUpperAlpha(cell(row, sheet.headers, mapping.name));
      const built: ImportRow = {
        key: `row-${index}`,
        sheetRow: index + 2,
        consumerNumber,
        name,
        fatherName: toUpperAlpha(cell(row, sheet.headers, mapping.fatherName)),
        phone: cell(row, sheet.headers, mapping.phone),
        address: toUpperAlpha(cell(row, sheet.headers, mapping.address)),
        status: 'ready',
        issue: '',
      };

      if (!consumerNumber && !name && !built.fatherName && !built.phone && !built.address) {
        return null;
      }

      if (!consumerNumber || !name) {
        built.status = 'invalid';
        built.issue = !consumerNumber ? 'Consumer number missing' : 'Name missing';
        return built;
      }

      if (seen.has(consumerNumber)) {
        built.status = 'duplicate';
        built.issue = 'Repeated in this file';
        return built;
      }

      seen.add(consumerNumber);
      return built;
    })
    .filter((row): row is ImportRow => row !== null);
}
