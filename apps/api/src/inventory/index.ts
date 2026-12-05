import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/index.js";
import { AdjustmentService } from "./adjustment.service.js";
import { ReceiptsController, StockController } from "./inventory.controller.js";
import { InventoryService } from "./inventory.service.js";

@Module({
  imports: [AuthModule],
  controllers: [ReceiptsController, StockController],
  providers: [InventoryService, AdjustmentService],
})
export class InventoryModule {}
