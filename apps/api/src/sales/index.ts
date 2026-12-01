import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/index.js";
import { OrderController } from "./order.controller.js";
import { OrderService } from "./order.service.js";
import { OperationsController } from "./operations.controller.js";
import { OperationsService } from "./operations.service.js";

@Module({
  imports: [AuthModule],
  controllers: [OrderController, OperationsController],
  providers: [OrderService, OperationsService],
})
export class SalesModule {}
