import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { LanguagePreferenceController } from './language-preference.controller';
import { LanguagePreferenceService } from './language-preference.service';

/** الدفعة 43: تفضيلات حساب شخصية (اللغة أولاً) فوق PostgreSQL. */
@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [LanguagePreferenceController],
  providers: [LanguagePreferenceService],
  exports: [LanguagePreferenceService],
})
export class PreferencesModule {}
