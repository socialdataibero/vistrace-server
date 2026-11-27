import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../auth.service';
import { JwtPayload } from '../jwt-payload.model';
import { UsersService } from 'src/modules/users/user.service';
import { ConfigService } from 'src/shared/config/config.service';
import { IberoSessionChecker } from '../ibero-session-checker';
import { isPublicVisitor } from '../public-visitor';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly _authService: AuthService,
    readonly _configService: ConfigService,
    private _usersService: UsersService,
    private readonly iberoSessions: IberoSessionChecker,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: _configService.getJwtConfig().secret,
    });
  }

  async validate(payload: JwtPayload) {
    if (payload.source === 'ibero') {
      // shortcut: tokens issued before session checks existed (no iberoSession) stay valid until they expire (12 h max).
      if (payload.iberoSession && !isPublicVisitor(payload.username) && !(await this.iberoSessions.isActive(payload.iberoSession))) {
        throw new HttpException('IBERO_SESSION_REVOKED', HttpStatus.UNAUTHORIZED);
      }
      return {
        username: payload.username,
        role: payload.role,
        source: 'ibero',
        isActive: true,
      };
    }

    const user = await this._authService.validateUser(payload);

    if (!user || user.isActive === false) {
      throw new HttpException('USER_NOT_FOUND', HttpStatus.UNAUTHORIZED);
    }

    return this._usersService.sanitizeUser(user);
  }
}