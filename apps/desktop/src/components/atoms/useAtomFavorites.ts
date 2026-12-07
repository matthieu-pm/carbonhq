import { useLocalStorage } from "@/hooks/useLocalStorage";

export function useAtomFavorites() {
  const [favorites, setFavorites] = useLocalStorage<string[]>("carbon.atoms.favorites", []);
  const toggle = (id: string) => setFavorites(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]);
  return { favorites, toggle };
}
