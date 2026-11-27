import { UserRoleEnum } from 'src/modules/users/enums/user-role.enum';

export interface JwtPayload {
  username: string;
  role: UserRoleEnum;
  source?: 'ibero';
  /** Session token from the Ibero Data handoff, re-checked against Ibero Data while the session is used. */
  iberoSession?: string;
  iat?: Date;
}
