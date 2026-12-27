<?php
/**
 * Фрагмент для /local/php_interface/init.php (если файла нет — создайте его с этим содержимым;
 * если есть — допишите строки ниже в конец, открывающий тег <?php второй раз не нужен).
 *
 * init.php подключается ядром на каждом хите до события OnPageStart,
 * поэтому EventManager::addEventHandler() здесь действует на текущий запрос
 * (см. https://docs.1c-bitrix.ru/pages/framework/events.html).
 */

$bravoSlotsFile = __DIR__ . '/include/bravo_slots.php';
if (is_file($bravoSlotsFile)) {
    require_once $bravoSlotsFile;
    \Bravo\Slots\Integration::register();
}
unset($bravoSlotsFile);
