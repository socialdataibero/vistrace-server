import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ExecuteQueryLimitedDto } from './execute-query.dto';

const errorsFor = (plain: object) =>
  validate(plainToInstance(ExecuteQueryLimitedDto, plain));

describe('ExecuteQueryLimitedDto limit', () => {
  it('refuses a limit above 10000', async () => {
    const errors = await errorsFor({ sql: 'SELECT 1', limit: 1e9 });
    expect(errors).toHaveLength(1);
    expect(Object.values(errors[0].constraints ?? {})).toEqual([
      'El límite no puede ser mayor que 10000.',
    ]);
  });

  it.each([
    { sql: 'SELECT 1', limit: 10000 },
    { sql: 'SELECT 1', limit: 250 },
    { sql: 'SELECT 1' },
  ])('accepts %j', async (plain) => {
    expect(await errorsFor(plain)).toEqual([]);
  });
});
