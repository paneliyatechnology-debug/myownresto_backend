import { loginWhere } from './login-id';
import { In } from 'typeorm';
import { plainToInstance } from 'class-transformer';
import { UpdateStaffDto } from './dto/auth.dto';
import { validateSync } from 'class-validator';

describe('Login identity', () => {
  it.each(['9876543210','919876543210','+91 (98765) 43210'])('matches %s', value => {
    expect(loginWhere(value)).toEqual({isActive:true, phone:In(['9876543210','+9876543210','919876543210','+919876543210'])});
  });
  it('normalizes staff and login emails', () => {
    const dto=plainToInstance(UpdateStaffDto,{email:' Staff+desk@Example.Com '});
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.email).toBe('staff+desk@example.com');
    expect(loginWhere('STAFF+desk@example.com')).toEqual({email:dto.email,isActive:true});
  });
  it.each(['','++919876543210','user@','@test.com','a b@test.com','123a','1234567891234567'])('rejects %s', value=>expect(()=>loginWhere(value)).toThrow());
});
