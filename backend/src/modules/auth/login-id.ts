import { BadRequestException, ConflictException } from '@nestjs/common';
import { isEmail } from 'class-validator';
import { In } from 'typeorm';

export function loginWhere(input: string) {
  const value = input.trim();
  if (value.includes('@')) {
    if (value.length > 254 || !isEmail(value)) throw new BadRequestException('Enter a valid email address.');
    return { email: value.toLowerCase(), isActive: true };
  }
  const digits = value.replace(/[\s()-]/g, '').replace(/^\+/, '');
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw new BadRequestException('Enter a valid mobile number.');
  const local = /^91[6-9]\d{9}$/.test(digits) ? digits.slice(2) : digits;
  const variants = [local, '+' + local];
  if (/^[6-9]\d{9}$/.test(local)) variants.push('91' + local, '+91' + local);
  return { phone: In(variants), isActive: true };
}

export function loginConflict(error: unknown): never {
  if (error && typeof error === 'object' && 'constraint' in error && error.constraint === 'users_login_email')
    throw new ConflictException('This login email is already registered.');
  throw error;
}
