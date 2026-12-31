# Karta graficzna: co da się odczytać

Podstawa panelu „Procesor i karta graficzna”. Makieta (`docs/mockups/karta-graficzna`) przyjęta 29.12.2026.

Zbudowane w `src-tauri/src/gpu.rs` i `cpu.rs`, ekran w `components/CpuPanel.tsx`:

| System | Cała karta | Programy | Użycie procesora i procesy |
| --- | --- | --- | --- |
| macOS | IOKit | IOKit | jak dotąd |
| Windows | liczniki `GPU Engine`, najbardziej zajęta część | te same liczniki | `GetSystemTimes`, `GetProcessTimes`; bez średniego obciążenia, bo Windows go nie liczy |
| Linux, AMD | `gpu_busy_percent` | `fdinfo` | `/proc` |
| Linux, inne sterowniki z `fdinfo` (np. Intel) | brak odczytu | `fdinfo` | `/proc` |
| Linux, zamknięty sterownik NVIDIA | brak odczytu | brak odczytu | `/proc` |

NVIDIA na Linuksie wymaga jej biblioteki NVML. Odpytywana co kilka sekund może nie pozwolić karcie zasnąć, więc nie ma jej bez próby na takim komputerze.

Kolejka ciężkiej pracy i zwalnianie sesji nadal biorą użycie procesora tylko na Macu (`Monitor::busy`). Nowy odczyt na Windowsie i Linuksie służy wyłącznie panelowi i paskowi (`Monitor::cpu`).

## macOS: sprawdzone 29.12.2026 na Apple M5 Pro, bez hasła administratora

| Co | Skąd w IOKit |
| --- | --- |
| Użycie całej karty | usługa `IOAccelerator`, `PerformanceStatistics`, `Device Utilization %` |
| Liczba rdzeni karty | ta sama usługa, `gpu-core-count` |
| Program | `AGXDeviceUserClient`, `IOUserClientCreator` = `pid 179, WindowServer` |
| Jego praca | `AppUsage`, suma `accumulatedGPUTime` (nanosekundy, rośnie) |

- Procent programu = przyrost `accumulatedGPUTime` / czas między odczytami. Pomiar przez 5 s: suma programów 21%, całość z 10 odczytów 0 do 26%, średnio 17%. Jednostka i sposób się zgadzają.
- Jeden program ma kilka klientów i kilka wpisów w `AppUsage`: sumować po pid. Klient, który zniknął, zmniejsza sumę, więc ujemny przyrost to 0.
- Pojedynczy odczyt całości skacze (od 0 do 26%). Pokazywać średnią z ok. 10 s, tak jak `Monitor::busy` w `cpu.rs`.
- Czytać przez IOKit: `IOServiceGetMatchingServices` i `IORegistryEntryCreateCFProperty`. Klienci są dziećmi usługi, więc trzeba przejść po nich przez `IORegistryEntryGetChildIterator`; samo dopasowanie po klasie może ich nie zwrócić, bo są `!registered`. Te same wywołania sprawdzone na tym Macu z Pythona: 74 klientów, 1,3 ms na odczyt. Kod w Ruście ma sprawdzone typy dla macOS, ale na żywo ruszy dopiero w Desk Dev. `ioreg` nie jest uruchamiane.
- Procesy czytać tylko przy otwartym panelu, jak dziś `ps`. Całość co 5 s razem z temperaturą.
- Maki z Intelem mają inną klasę klienta: tam pokazać całość, a przy programach nic. Nie sprawdzone.

## Windows: z dokumentacji, nie sprawdzone na maszynie

- Liczniki wydajności (PDH): `\GPU Engine(*)\Utilization Percentage`. Nazwa wpisu zaczyna się od `pid_<n>_` i kończy rodzajem silnika, np. `engtype_3D`. Nazwy trzeba wyliczyć, nie zgadywać.
- Całość według Menedżera zadań to najbardziej zajęty silnik, a nie suma wszystkich.
- Czy wystarczą zwykłe uprawnienia: źródła tego nie mówią, sprawdzić na maszynie testowej. Gdy licznika nie ma: „brak odczytu”.

## Linux: z dokumentacji, nie sprawdzone na maszynie

- Program: `/proc/<pid>/fdinfo/*`, pola `drm-engine-<nazwa>` w nanosekundach (przyrost jak na Macu). Ten sam `drm-client-id` liczyć raz. Zwykły użytkownik powinien widzieć tylko swoje programy.
- Całość dla AMD: `/sys/class/drm/card*/device/gpu_busy_percent`. To wiem z praktyki, wyszukiwanie tego nie potwierdziło.
- NVIDIA: biblioteka NVML (`nvmlDeviceGetUtilizationRates`, `nvmlDeviceGetProcessUtilization`), ładowana tylko, gdy jest. Użytkownicy zgłaszają, że wynik na program bywa niepełny, a całość na części kart nieobsługiwana.
- Intel i sterowniki bez tych pól: „brak odczytu”.

Dziś na obu systemach Desk nie czyta nawet użycia procesora (`cpu.rs`, `mod os` dla innych systemów). Bez niego nie da się tam napisać „grzeje procesor”, więc przy budowie warto dodać oba odczyty razem.

Źródła: [DRM client usage stats](https://docs.kernel.org/gpu/drm-usage-stats.html), [GPU w Menedżerze zadań](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/), [liczniki GPU na program](https://learn.microsoft.com/en-us/answers/questions/5641645/how-to-get-the-special-process-gpu-usage-with-the), [NVML](https://docs.nvidia.com/deploy/nvml-api/group__nvmlDeviceQueries.html), [NVML na program, zgłoszenie](https://forums.developer.nvidia.com/t/questions-on-per-process-gpu-utilization/265460).
