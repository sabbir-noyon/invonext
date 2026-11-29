import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/index.js";
import {
  ProductsController,
  SkusController,
  SuppliersController,
  WarehousesController,
} from "./business.controller.js";
import { BusinessService } from "./business.service.js";

@Module({
  imports: [AuthModule],
  controllers: [
    ProductsController,
    SkusController,
    WarehousesController,
    SuppliersController,
  ],
  providers: [BusinessService],
})
export class BusinessModule {}
