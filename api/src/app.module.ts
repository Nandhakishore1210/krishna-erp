import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Db } from './db/db.service';
import { cfg } from './config';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AuthGuard } from './auth/guards';
import { MastersController } from './masters/masters.controller';
import { StockController } from './stock/stock.controller';
import { StockService } from './stock/stock.service';
import { PurchasesController } from './purchases/purchases.controller';
import { CustomersController } from './sales/customers.controller';
import { SalesController } from './sales/sales.controller';
import { SalesService } from './sales/sales.service';
import { TripsController } from './trips/trips.controller';
import { DriverController } from './driver/driver.controller';
import { UsersController } from './users/users.controller';
import { DelegationsController } from './users/delegations.controller';
import { ProductionController } from './production/production.controller';
import { PayrollController } from './payroll/payroll.controller';
import { ExpensesController } from './expenses/expenses.controller';
import { ReportsController } from './reports/reports.controller';
import { ImportController } from './import/import.controller';
import { MessagesController } from './messages/messages.controller';
import { PrintController } from './print/print.controller';
import { BusinessController } from './business/business.controller';
import { ReturnsController } from './returns/returns.controller';
import { ReturnsService } from './returns/returns.service';
import { SettlementsController } from './settlements/settlements.controller';
import { ExpiryController } from './stock/expiry.controller';
import { ErrorsFilter } from './common/errors.filter';

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: cfg.RATE_GLOBAL_PER_MIN }])],
  controllers: [AuthController, MastersController, StockController, PurchasesController, CustomersController, SalesController, TripsController, DriverController, UsersController, DelegationsController, ProductionController, ReturnsController, SettlementsController, ExpiryController, PayrollController, ExpensesController, ImportController, MessagesController, PrintController, BusinessController, ReportsController],
  providers: [Db, AuthService, StockService, SalesService, ReturnsService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ErrorsFilter }],
})
export class AppModule {}
