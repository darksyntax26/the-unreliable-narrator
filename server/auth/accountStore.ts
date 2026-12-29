import { getProfileRepository } from '../game/profileStore.js';
import type { AccountRepository } from '../repositories/accountRepository.js';
import { InMemoryAccountRepository } from '../repositories/inMemoryAccountRepository.js';

let activeAccountRepo: AccountRepository | null = null;

export function setAccountRepository(repo: AccountRepository): void {
  activeAccountRepo = repo;
}

export function peekAccountRepository(): AccountRepository | null {
  return activeAccountRepo;
}

export function resetAccountRepositoryForTest(): void {
  activeAccountRepo = null;
}

export function getAccountRepository(): AccountRepository {
  if (!activeAccountRepo) {
    activeAccountRepo = new InMemoryAccountRepository(getProfileRepository());
  }
  return activeAccountRepo;
}
