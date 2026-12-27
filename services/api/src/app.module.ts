import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { PermissionsGuard } from './auth/auth.guard';
import { DatabaseUnavailableFilter } from './database/database-unavailable.filter';
import { AuthModule } from './auth/auth.module';
import { CatalogModule } from './catalog/catalog.module';
import { CheckoutModule } from './checkout/checkout.module';
import { DatabaseModule } from './database/database.module';
import { DeliveryModule } from './delivery/delivery.module';
import { HealthController } from './health/health.controller';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { ProductImagesModule } from './product-images/product-images.module';
import { RegionsModule } from './regions/regions.module';
import { SellerOnboardingModule } from './seller-onboarding/seller-onboarding.module';
import { SellerProductsModule } from './seller-products/seller-products.module';
import { SellerFinanceModule } from './seller-finance/seller-finance.module';
import { AfterSalesModule } from './after-sales/after-sales.module';
import { OperationsModule } from './operations/operations.module';
import { DeliveryFeesModule } from './delivery-fees/delivery-fees.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { AdminStaffModule } from './admin-staff/admin-staff.module';
import { PromotionsModule } from './promotions/promotions.module';
import { InventoryModule } from './inventory/inventory.module';
import { SupportModule } from './support/support.module';
import { AccountSecurityModule } from './account-security/account-security.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OpsModule } from './ops/ops.module';
import { OfflineSyncModule } from './offline-sync/offline-sync.module';
import { ReportsModule } from './reports/reports.module';
import { ContentModule } from './content/content.module';
import { RiskModule } from './risk/risk.module';
import { OpsTasksModule } from './ops-tasks/ops-tasks.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { TaxonomyModule } from './taxonomy/taxonomy.module';
import { LoyaltyModule } from './loyalty/loyalty.module';
import { OnboardingTrainingModule } from './onboarding-training/onboarding-training.module';
import { PreferencesModule } from './preferences/preferences.module';
import { InvoicesModule } from './invoices/invoices.module';
import { ReferralsModule } from './referrals/referrals.module';
import { WalletModule } from './wallet/wallet.module';
import { SellerClosureModule } from './seller-closure/seller-closure.module';
import { ProductQuestionsModule } from './product-questions/product-questions.module';
import { StockCountModule } from './stock-count/stock-count.module';
import { SavedListsModule } from './saved-lists/saved-lists.module';
import { StoreFollowsModule } from './store-follows/store-follows.module';
import { SavedSearchesModule } from './saved-searches/saved-searches.module';
import { RecentlyViewedModule } from './recently-viewed/recently-viewed.module';
import { DriverAvailabilityModule } from './driver-availability/driver-availability.module';
import { SellerAnnouncementsModule } from './seller-announcements/seller-announcements.module';
import { DeliveryWindowModule } from './delivery-window/delivery-window.module';
import { RequestLoggingMiddleware } from './ops/request-logging.middleware';
import { SecurityHeadersMiddleware } from './ops/security-headers.middleware';

@Module({
  imports: [
    DatabaseModule,
    RegionsModule,
    CatalogModule,
    AuthModule,
    OrdersModule,
    SellerProductsModule,
    ProductImagesModule,
    SellerOnboardingModule,
    CheckoutModule,
    DeliveryModule,
    PaymentsModule,
    SellerFinanceModule,
    AfterSalesModule,
    OperationsModule,
    DeliveryFeesModule,
    DiscoveryModule,
    AdminStaffModule,
    PromotionsModule,
    InventoryModule,
    SupportModule,
    AccountSecurityModule,
    NotificationsModule,
    OpsModule,
    OfflineSyncModule,
    ReportsModule,
    ContentModule,
    RiskModule,
    OpsTasksModule,
    SchedulerModule,
    TaxonomyModule,
    LoyaltyModule,
    OnboardingTrainingModule,
    PreferencesModule,
    InvoicesModule,
    ReferralsModule,
    WalletModule,
    SellerClosureModule,
    ProductQuestionsModule,
    StockCountModule,
    SavedListsModule,
    StoreFollowsModule,
    SavedSearchesModule,
    RecentlyViewedModule,
    DriverAvailabilityModule,
    SellerAnnouncementsModule,
    DeliveryWindowModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: DatabaseUnavailableFilter },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SecurityHeadersMiddleware, RequestLoggingMiddleware).forRoutes('*');
  }
}
