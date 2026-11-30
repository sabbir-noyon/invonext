import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/index.js";
import { ReceiptsController, StockController } from "./inventory.controller.js";
import { InventoryService } from "./inventory.service.js";

@Module({
  imports: [AuthModule],
  controllers: [ReceiptsController, StockController],
  providers: [InventoryService],
})
export class InventoryModule {}
