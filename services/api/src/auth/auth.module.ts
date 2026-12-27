import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { AuthController } from './auth.controller';
import { AuthGuard, PermissionsGuard, RolesGuard } from './auth.guard';
import { AUTH_REPOSITORY, AuthRepository } from './auth.repository';
import { PrismaAuthRepository } from './prisma-auth.repository';
import { AUTH_CLOCK, AuthService } from './auth.service';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthGuard,
    RolesGuard,
    PermissionsGuard,
    {
      provide: AUTH_REPOSITORY,
      useFactory: (prisma: PrismaService): AuthRepository =>
        new PrismaAuthRepository(prisma),
      inject: [PrismaService],
    },
    { provide: AUTH_CLOCK, useValue: () => Date.now() },
  ],
  exports: [AuthService, AuthGuard, RolesGuard, PermissionsGuard, AUTH_REPOSITORY, AUTH_CLOCK],
})
export class AuthModule {}
