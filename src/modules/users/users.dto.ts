import {
  IsEmail,
  IsString,
  MinLength,
  IsUUID,
  IsOptional,
  MaxLength,
  IsEnum,
  Matches,
  IsIn,
  IsUrl,
} from "class-validator";
import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  OmitType,
} from "@nestjs/swagger";

import { PaginationDto } from "../../common/dto/pagination.dto";

import { UserStatus } from "./entities/user.entity";

// ──────────────────────────────────────────────────────────────────────────────
// DTOs
// ──────────────────────────────────────────────────────────────────────────────

export class ListUsersDto extends PaginationDto {
  @ApiPropertyOptional({
    enum: UserStatus,
    description: "Filter by account status",
  })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({ description: "Filter by role UUID" })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({
    description: "Search by name, email, username or phone number",
  })
  @IsOptional()
  @IsString()
  search?: string;
}

export class CreateUserDto {
  @ApiProperty({ example: "admin@carstore.vn" })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: "Nguyen Van A" })
  @IsString()
  @Matches(/\S/)
  @MinLength(1)
  @MaxLength(150)
  fullName!: string;

  @ApiProperty({ description: "UUID of the role to assign" })
  @IsUUID()
  roleId!: string;

  @ApiPropertyOptional({ example: "+84912345678" })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;
}

// Password and role changes have separate endpoints.
export class UpdateUserDto extends PartialType(
  OmitType(CreateUserDto, ["roleId"] as const),
) {
  @ApiPropertyOptional({ description: "URL of the user's avatar image" })
  @IsOptional()
  @IsUrl()
  avatarUrl?: string;

  @ApiPropertyOptional({
    enum: [UserStatus.ACTIVE, UserStatus.INACTIVE],
    description: "Account status",
  })
  @IsOptional()
  @IsIn([UserStatus.ACTIVE, UserStatus.INACTIVE])
  status?: UserStatus;
}

export class UpdateRoleDto {
  @ApiProperty({ description: "UUID of the new role to assign" })
  @IsUUID()
  roleId!: string;
}
