import { PrismaService } from './prisma.service';

describe('PrismaService', () => {
  let service: PrismaService;

  beforeEach(() => {
    service = new PrismaService();
  });

  it('instantiates PrismaService cleanly with models available', () => {
    expect(service).toBeDefined();
    expect(service.user).toBeDefined();
    expect(service.verificationDeliveryLog).toBeDefined();
  });

  it('exposes the virtual number pool model used for assignment (RF-11)', () => {
    expect(service.virtualNumberPool).toBeDefined();
  });
});
