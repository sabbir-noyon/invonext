import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/index.js";
import { PurchaseController } from "./purchase.controller.js";
import { PurchaseService } from "./purchase.service.js";

@Module({
  imports: [AuthModule],
  controllers: [PurchaseController],
  providers: [PurchaseService],
})
export class PurchaseModule {}
