import { mentionsTable } from './canvases.service';

describe('mentionsTable', () => {
  it('finds a table in source nodes and SQL text, whatever the case', () => {
    expect(mentionsTable('{"config":{"tableName":"datos"}}', 'datos')).toBe(true);
    expect(mentionsTable('{"query":"SELECT * FROM Datos WHERE x"}', 'datos')).toBe(true);
  });

  it('does not match a longer name that only contains it', () => {
    expect(mentionsTable('{"tableName":"datos_2024"}', 'datos')).toBe(false);
  });
});
