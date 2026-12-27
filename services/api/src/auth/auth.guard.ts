import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { bilingualError } from '../common/errors';
import { AuthService } from './auth.service';
import { AuthPrincipal, Role } from './auth.types';
import { hasPermission, isAdminPath, requiredPermission } from './permissions';

export const ROLES_KEY = 'roles';

/** تقييد نقطة بأدوار محددة، مثال: @Roles('admin', 'seller'). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/** الهوية الحالية داخل المتحكم: @CurrentUser() user: AuthPrincipal. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthPrincipal => {
    return ctx.switchToHttp().getRequest().user as AuthPrincipal;
  },
);

/** يتحقق من Bearer JWT ويلحق الهوية بالطلب؛ غيابه أو فساده = 401 ثنائي. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const header = request.headers?.authorization;
    const token =
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice('Bearer '.length).trim()
        : '';
    const cached = request.user as AuthPrincipal | undefined;
    const principal =
      cached && request.__authToken === token && token
        ? cached
        : token
          ? await this.authService.authenticate(token)
          : undefined;
    if (!principal) {
      throw bilingualError(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHORIZED',
        'سجّل الدخول أولاً',
        'Sign in first',
      );
    }
    request.user = principal;
    return true;
  }
}

/** يفرض @Roles بعد AuthGuard؛ دور غير مسموح = 403 ثنائي. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) return true;
    const user = context.switchToHttp().getRequest().user as AuthPrincipal | undefined;
    if (!user || !roles.includes(user.role)) {
      throw bilingualError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'ليست لديك صلاحية لهذا الإجراء',
        'You do not have permission for this action',
      );
    }
    return true;
  }
}

/**
 * الدفعة 18: فرض صلاحيات الأدوار الفرعية خادمياً على كل مسارات
 * الإدارة (حارس عالمي يعمل قبل حرّاس المتحكمات). بلا رمز صالح يمرّر
 * ليُنتج AuthGuard ‏401؛ بغير إدارة يمرّر ليُنتج RolesGuard ‏403؛
 * وإدارة بلا الصلاحية المطلوبة = 403 صريح. مسار /admin/ غير مصنّف
 * في الخريطة مغلق لغير المالك (فشل مغلق).
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const method = String(request.method ?? 'GET').toUpperCase();
    const path = String(request.path ?? request.url ?? '/');
    const required = requiredPermission(method, path);
    if (!required && !isAdminPath(path)) return true;
    const header = request.headers?.authorization;
    const token =
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice('Bearer '.length).trim()
        : '';
    if (!token) return true; // AuthGuard ينتج 401
    const principal = await this.authService.authenticate(token);
    if (!principal) return true; // AuthGuard ينتج 401
    request.user = principal;
    request.__authToken = token;
    if (principal.role !== 'admin') {
      if (required?.shared) return true; // عميل/بائع/سائق: RolesGuard يحكم
      return true; // RolesGuard ينتج 403
    }
    const allowed = required
      ? (Array.isArray(required.permission)
          ? required.permission
          : [required.permission]
        ).some((perm) => hasPermission(principal.adminRole, perm))
      : principal.adminRole === 'owner';
    if (!allowed) {
      throw bilingualError(
        HttpStatus.FORBIDDEN,
        'STAFF_PERMISSION_DENIED',
        'دورك الإداري لا يملك صلاحية هذا الإجراء',
        'Your staff role does not have permission for this action',
      );
    }
    return true;
  }
}
