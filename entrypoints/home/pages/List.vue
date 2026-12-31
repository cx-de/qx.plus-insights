<template>
  <div class="flex min-h-0 flex-col">
    <h1 class="sr-only">{{ $t('list') }}</h1>
    <!-- min-w-0 on the column: a content-sized track grew to the wide table and scrolled the page -->
    <div class="mx-auto flex w-full min-h-0 flex-col gap-4">
      <div class="flex w-full min-w-0 min-h-0 flex-col">

        <Card class="flex w-full min-w-0 min-h-0 flex-col p-4 sm:p-5">
          <!-- Card p-5 is the only padding: CardHeader/CardContent defaults added 24px and pushed the page into scrolling -->
          <CardHeader class="p-0">
            <div class="flex flex-wrap items-center justify-start gap-5 mb-2">
              <!-- v-show here, not on the strip: a hidden strip still left this empty flex item and its gap-5 -->
              <div v-show="Object.keys(rowSelection).length" class="w-full">
                
                <!-- one row, labels sr-only: the stacked label/field layout ate ~180px above the table -->
                <div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-muted/60 px-3 py-2">
                  <Badge class="h-7 px-3">
                    {{ Object.keys(rowSelection).length }} {{ $t('selected') }}
                  </Badge>

                  <div class="hidden h-6 w-px bg-border sm:block" aria-hidden="true"></div>

                  <!-- one row can only join an existing group, so the name field was dead weight -->
                  <template v-if="Object.keys(rowSelection).length > 1">
                    <Label for="new_group_name" class="sr-only">{{ $t('new_group_name') }}</Label>
                    <Input id="new_group_name" v-model="groupName"
                      type="text" class="h-8 w-56 bg-background"
                      :placeholder="$t('new_group_name')" />
                    <span class="text-xs uppercase tracking-wide text-muted-foreground">
                      {{ $t('or') }}
                    </span>
                  </template>

                  <Label for="existing_group" class="sr-only">{{ $t('select_existing_group') }}</Label>
                  <Select v-model="selectedGroup">
                    <SelectTrigger id="existing_group" class="h-8 w-56 bg-background">
                      <SelectValue :placeholder="$t('select_existing_group')" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem v-for="group in allGroups" :key="group.id"
                          :value="group.id">
                          {{ group.group_name }}
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Button size="sm" class="h-8" @click="combineRows()"
                    :disabled="Object.keys(rowSelection).length === 1 && !selectedGroup">
                    {{ $t('combine') }}
                  </Button>

                  <template v-if="Object.keys(rowSelection).length === 1 && !isCashRow(currentRow)">
                    <Button size="sm" variant="outline" class="h-8 sm:ml-auto bg-background" @click="openModal(currentRow, 'stock')">
                      <AlarmClockPlus class="h-4 w-4" />
                      {{ $t('set_alert') }}
                    </Button>
                  </template>

                  <Button size="sm" variant="ghost" class="h-8" :class="{ 'sm:ml-auto': Object.keys(rowSelection).length > 1 || isCashRow(currentRow) }"
                    @click="rowSelection = {}">
                    <X />
                    {{ $t('clear_selection') }}
                  </Button>
                </div>

              </div>
              <!-- Right Section: Filters and Actions -->
              <div class="py-0 flex flex-wrap gap-2 items-center justify-between w-full">

                <!-- Filters left, actions right -->
                <div class="flex flex-wrap gap-2 items-center">
                <div class="relative w-full sm:w-[260px]">
                  <Search class="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <!-- v-model="globalFilter" -->
                  <Input  type="search"
                    v-model="globalFilterInput"
                    :placeholder="t('search')" :aria-label="t('search')" class="pl-8 w-full" />
                </div>

                <AccountFilter compact trigger-class="h-9 w-full sm:w-auto"
                  @change="onAccountFilterChange()" />
                <CombineSwitch :rows="accountViewFilter(mainListData)" @change="onCombineChange()" />
                </div>

                <div class="flex flex-wrap gap-2 items-center">

                
                <DropdownMenu @update:open="onColumnMenuOpen">
                  <DropdownMenuTrigger as-child>
                      <Button variant="outline">
                        <ListFilter />
                        <span class="sm:whitespace-nowrap">
                          {{ $t('view') }}
                        </span>
                      </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" class="w-72">
                      <div class="relative p-1">
                        <Search class="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <!-- keydown.stop: the menu's typeahead otherwise swallows the keystrokes -->
                        <Input v-model="columnSearch" :placeholder="$t('search_columns')" class="h-8 pl-8"
                          @keydown.stop />
                      </div>
                      <DropdownMenuSeparator />
                      <div class="max-h-[60vh] overflow-y-auto overflow-x-hidden">
                        <template v-for="section in menuSections" :key="section.key">
                          <DropdownMenuLabel v-if="menuSections.length > 1" class="text-xs font-medium text-muted-foreground">
                            {{ $t(section.key) }}
                          </DropdownMenuLabel>
                          <div v-for="colId in section.ids" :key="colId" class="group flex items-center">
                            <!-- keydown.stop: menu typeahead and Escape-to-close otherwise fire while typing -->
                            <div v-if="editingColId === colId" class="flex flex-1 items-center gap-1 py-0.5 pl-2">
                              <Input :ref="focusOnMount" v-model="editingLabel" :maxlength="40" :placeholder="t(colId)"
                                :aria-label="$t('rename_column')" class="h-7 px-2 text-sm"
                                @keydown.stop @keydown.enter.prevent="saveColumnLabel" @keydown.esc.prevent="editingColId = ''"
                                @blur="saveColumnLabel" />
                              <!-- mousedown.prevent keeps focus in the input, so blur doesn't save before Cancel runs -->
                              <Button size="icon" variant="ghost" class="h-7 w-7 shrink-0 text-primary"
                                :title="$t('save')" :aria-label="$t('save')"
                                @mousedown.prevent @click.stop="saveColumnLabel">
                                <Check class="h-4 w-4" />
                              </Button>
                              <Button size="icon" variant="ghost" class="h-7 w-7 shrink-0 text-muted-foreground"
                                :title="$t('cancel')" :aria-label="$t('cancel')"
                                @mousedown.prevent @click.stop="editingColId = ''">
                                <X class="h-4 w-4" />
                              </Button>
                            </div>
                            <DropdownMenuCheckboxItem v-else
                              class="flex-1 min-w-0"
                              :model-value="columnOrder.includes(colId)"
                              @update:model-value="(value) => toggleColumn(colId, value)">
                              <span class="truncate" :title="colLabel(colId)">{{ colLabel(colId) }}</span>
                            </DropdownMenuCheckboxItem>
                            <Button v-if="columnLabels[colId] && editingColId !== colId" size="icon" variant="ghost"
                              class="h-7 w-7 shrink-0 text-muted-foreground"
                              :title="$t('reset_column_name')" :aria-label="$t('reset_column_name')"
                              @click.stop="columnLabelSave(colId, '')">
                              <RotateCcw class="h-3.5 w-3.5" />
                            </Button>
                            <Button v-if="editingColId !== colId" size="icon" variant="ghost"
                              class="h-7 w-7 shrink-0 text-muted-foreground opacity-40 group-hover:opacity-100 focus-visible:opacity-100"
                              :title="$t('rename_column')" :aria-label="$t('rename_column')"
                              @click.stop="startColumnRename(colId)">
                              <Pencil class="h-3.5 w-3.5" />
                            </Button>
                            <Button v-if="editingColId !== colId" size="icon" variant="ghost" class="h-7 w-7 shrink-0"
                              :class="stickyColumns.includes(colId)
                                ? 'text-primary'
                                : 'text-muted-foreground opacity-40 group-hover:opacity-100 focus-visible:opacity-100'"
                              :disabled="!columnOrder.includes(colId)"
                              :title="$t(stickyColumns.includes(colId) ? 'unpin_column' : 'pin_column')"
                              :aria-label="$t(stickyColumns.includes(colId) ? 'unpin_column' : 'pin_column')"
                              :aria-pressed="stickyColumns.includes(colId)"
                              @click.stop="toggleSticky(colId)">
                              <Pin class="h-3.5 w-3.5" :class="{ 'fill-current': stickyColumns.includes(colId) }" />
                            </Button>
                          </div>
                          <DropdownMenuSeparator v-if="section.key === 'pinned_columns' && menuSections.length > 1" />
                        </template>
                        <div v-if="!menuColumns.length" class="px-2 py-4 text-center text-sm text-muted-foreground">
                          {{ $t('no_results') }}
                        </div>
                      </div>
                  </DropdownMenuContent>
                </DropdownMenu>


                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button variant="outline">
                      <Download />
                      <span class="sm:whitespace-nowrap">
                        {{ $t('export') }}
                      </span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent class="w-56">
                    <DropdownMenuLabel>{{ $t('export') }}</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem @click="exportCSV()">
                        <File class="mr-2 h-4 w-4" />
                        <span>{{ $t('csv') }}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem @click="exportXlsx()">
                        <FileSpreadsheet class="mr-2 h-4 w-4" />
                        <span>{{ $t('xlsx') }}</span>
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>

                <Button @click="isOpenAlertList=true" variant="outline" 
                  class="flex items-center">
                  <AlarmClockPlus />
                  <span class="sm:whitespace-nowrap">
                    {{ $t('alerts') }}
                  </span>
                </Button>

                <Button @click="reloadPriceData(true)" variant="outline" 
                  class="flex items-center" :disabled="isPriceLoading">
                  <!-- Not disabled while refreshing: a click must reach reloadPriceData to get the "already running" toast. -->
                  <RefreshCcw class="motion-reduce:animate-none"
                    :class="{ 'animate-spin opacity-50': isPriceLoading || isRefreshing }"  />
                  <span class="sm:whitespace-nowrap">
                    {{ isPriceLoading ? $t('loading') : $t('reload') }}
                  </span>
                </Button>

                <!-- Cached rows are already on screen, so say they are about to change. -->
                <span v-if="isSyncing && !isLoading" role="status"
                  class="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <RefreshCcw class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {{ $t('fetching_latest_data') }}
                </span>
                <span v-else-if="listUpdatedAt && mainListData.length" class="text-xs tabular-nums"
                  :class="apiAuthFailed ? 'text-destructive' : 'text-muted-foreground'">
                  {{ $t('update_at') }}: {{ formatTimestamp(listUpdatedAt) }}
                  <template v-if="apiAuthFailed">({{ $t('stale') }})</template>
                </span>
                </div>

              </div>
            </div>
          </CardHeader>
          <CardContent class="flex min-h-0 flex-col p-0">
            <div class="flex min-h-0 flex-col">
              
              
                <!-- Height comes from the min-h-0 flex chain up to Layout, so banners and the selection strip need no pixel budget -->
                <div ref="dt" @scroll.passive="onTableScroll" :class="{ 'scrolled-x': isScrolledX, 'footer-floating': isFooterFloating }" class="rounded-md border w-full min-h-[240px] max-sm:max-h-[75dvh] overflow-auto">
                 
                  <Table id="table_list">
                      <TableHeader class="bg-muted sticky top-0 z-10">
                       
                          
                          <VueDraggableNext 
                          v-model="columnOrder" 
                          tag="tr" 
                          handle=".drag-handle"
                          @end="onDragEnd"
                          :move="onMoveColumn"
                        >
                            <TableHead v-for="header in table.getHeaderGroups()[0]?.headers"
                              :key="header.id"
                              :class="[
                                header.column.getIsSorted() ? 'bg-accent text-accent-foreground' : '',
                                !nonDraggableColumns.includes(header.column.id) ? 'cursor-move drag-handle' : '',
                                cellClass(header.column.id, 'z-20')
                              ]" :style="stickyStyle(header.column.id)" :data-col="header.column.id" draggable="true"
                              :aria-sort="header.column.getIsSorted() === 'asc' ? 'ascending' : header.column.getIsSorted() === 'desc' ? 'descending' : undefined">
                              <div :class="{'w-80': header.id === 'stock_name',}">
                                <FlexRender
                                  v-if="!header.isPlaceholder"
                                  :render="header.column.columnDef.header"
                                  :props="header.getContext()"
                                />
                              </div>
                            </TableHead>
                        </VueDraggableNext>

                        </TableHeader>


                      <TableBody>
                        <template v-if="displayRows.length">
                          <template v-for="row in displayRows" :key="row.id">

                            <TableRow v-if="row.depth==0"
                            :class="{ 'group-row' : row.original?.isGroup,
                              'row-selected': row.getIsSelected() }">

                              <TableCell v-for="cell in row.getVisibleCells()" :key="cell.id"
                                :class="cellClass(cell.column.id)" :style="stickyStyle(cell.column.id)">

                                <span :data-wkn="row.original.wkn" :data-position="accountPositionKey(row.original)" :data-field="cell.column.id"
                                class="price_cell">
                                
                                <!-- group line -->
                                <template v-if="row.original.isGroup">
                                    <template v-if="cell.column.id === 'select'">
                                      <Button @click="askConfirm($t('confirm_remove_group'), () => removeGroup(row.original.id))"
                                        class="mr-2 h-8 w-8" size="icon" variant="ghost"
                                        :title="$t('delete_group')" :aria-label="$t('delete_group')">
                                        <Trash class="h-4 w-4 text-destructive" />
                                      </Button>
                                    </template>

                                    <template v-else-if="cell.column.id === 'stock_name'">
                                      <div class="flex items-center">
                                        <Button @click="row.toggleExpanded()" class="mr-2 h-8 w-8" size="icon" variant="ghost"
                                          :aria-expanded="row.getIsExpanded()" :aria-label="$t(row.getIsExpanded() ? 'collapse_group' : 'expand_group')">
                                          <ChevronRight class="h-4 w-4 transition-transform" :class="{ 'rotate-90': row.getIsExpanded() }" />
                                        </Button>
                                        <template v-if="editGroupId===row.original.id">
                                          <div class="flex w-full max-w-sm items-center gap-1.5">
                                            <Input v-model="editGroupName" :placeholder="$t('new_group_name')" :aria-label="$t('new_group_name')" class="h-8 bg-background text-foreground font-normal" />
                                            <Button @click="updateGroup(editGroupId)" size="icon" class="h-8 w-8 shrink-0" :aria-label="$t('save')" :title="$t('save')">
                                              <Save class="h-4 w-4" />
                                            </Button>
                                            <Button @click="editGroupId=0" size="icon" variant="ghost" class="h-8 w-8 shrink-0" :aria-label="$t('cancel')" :title="$t('cancel')">
                                              <X class="h-4 w-4" />
                                            </Button>
                                          </div>
                                        </template>
                                        <template v-else>
                                          <div class="flex items-center ml-auto">
                                            {{  row.original.group_name }}
                                            <Button @click="editGroup(row.original.id)" size="icon" variant="ghost" class="ml-1 h-8 w-8"
                                              :aria-label="$t('edit_group')" :title="$t('edit_group')">
                                              <Pencil class="h-4 w-4" />
                                            </Button>
                                          </div>
                                        </template>
                                      </div>
                                    </template>


                                    <template v-else-if="cell.column.id === 'total_entry_value'">
                                      {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['total_entry_value']) }}
                                    </template>
                                   
                                   <template v-else-if="cell.column.id === 'profit_loss_price'">
                                       {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['profit_loss_price']) }}
                                    </template>
                                   
                                    <template v-else-if="cell.column.id === 'profit_loss_percentage'">
                                      {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['profit_loss_percentage']) }}
                                   </template>
                                    
                                   <template v-else-if="cell.column.id === 'total_value'">
                                      {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['total_value']) }}
                                   </template>

                                   <template v-else-if="cell.column.id === 'future_total_value'">
                                      {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['future_total_value']) }}
                                   </template>

                                  <template v-else-if="cell.column.id === 'position_percentage'">
                                    {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['position_percentage']) }}
                                  </template>

                                 <template v-else-if="cell.column.id === 'position_target_percentage'">
                                   {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['position_target_percentage']) }}
                                 </template>
                                 <template v-else-if="cell.column.id === 'profit_loss_target'">
                                   {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['profit_loss_target']) }}
                                 </template>
                                 <template v-else-if="cell.column.id === 'profit_loss_target_pa'">
                                   {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['profit_loss_target_pa']) }}
                                 </template>
                                 <template v-else-if="cell.column.id === 'profit_loss_target_per_day'">
                                   {{  formatGermanNumber(getScopedGroupTotals(row.original.id)['profit_loss_target_per_day']) }}
                                 </template>
                                 <template v-else-if="cell.column.id === 'actions'">
                                    <Button size="icon" variant="ghost" class="h-8 w-8" @click="openModal(row.original,'group')"
                                      :aria-label="$t('set_alert')" :title="$t('set_alert')">
                                      <AlarmClockPlus class="h-4 w-4" />
                                    </Button>
                                 </template>
                                   
                                 <template v-else>
                                 </template>
                                    
                                </template>

                                <!-- Normal line -->
                                <template v-else>

                                  <!-- Cash is a balance, not a position: only value, broker and account columns mean anything. -->
                                  <template v-if="isCashRow(row.original)">
                                    <!-- Selectable so cash lines can be grouped, with each other or with positions. -->
                                    <FlexRender v-if="['select', 'broker', 'account'].includes(cell.column.id)":render="cell.column.columnDef.cell" :props="cell.getContext()" />
                                    <template v-else-if="cell.column.id === 'stock_name'">
                                      {{ cashLabel(row.original) }}
                                    </template>
                                    <!-- Repeated in WKN so the line still reads as cash once the name column is scrolled away. -->
                                    <template v-else-if="cell.column.id === 'wkn'">{{ cashBaseLabel(row.original) }}</template>
                                    <template v-else-if="cell.column.id === 'total_entry_value' || cell.column.id === 'total_value'">
                                      {{ numberToGerman(cashAmount(row.original)) }}
                                    </template>
                                    <template v-else>&nbsp;</template>
                                  </template>

                                  <!-- Combined rows are display-only; per-account inputs live on the split view, while selection and alerts act on all accounts. -->
                                  <template v-else-if="row.original.isCombined && cell.column.id === 'stock_name'">
                                    {{ row.original.stock_name }}
                                    <Badge variant="secondary" class="ml-1 font-normal">
                                      {{ $t('accounts_selected', { count: row.original.combined_count }) }}
                                    </Badge>
                                  </template>
                                  <template v-else-if="row.original.isCombined && ['notes', 'position_target_percentage'].includes(cell.column.id)">&nbsp;</template>

                                  <template v-else-if="cell.column.id === 'isin'">
                                    <a v-if="isinLink" :href="formattedISINLink(row.original.isin)" target="_blank"
                                        class="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                                        <StockInfoCard :wkn="row.original.isin" 
                                          :info="row.original" 
                                          :columns="columnOrder" />
                                    </a>
                                    <template v-else>
                                      <StockInfoCard :wkn="row.original.isin" 
                                        :info="row.original" 
                                        :columns="columnOrder" />
                                    </template>
                                  </template>

                                  <template v-else-if="cell.column.id === 'wkn'">
                                    <a v-if="wknLink" :href="formattedWKNLink(row.original.wkn)" target="_blank"
                                        class="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                                      <StockInfoCard :wkn="row.original.wkn" 
                                        :info="row.original" 
                                        :columns="columnOrder" />
                                    </a>
                                    <template v-else>
                                      <StockInfoCard :wkn="row.original.wkn" 
                                        :info="row.original" 
                                        :columns="columnOrder" />
                                    </template>
                                  </template>

                                  <template v-else-if="cell.column.id === 'type'">
                                    {{ row.original.type ? $t(row.original.type) : '' }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'stocks_owned'">
                                    {{  formatQuantity(row.original.stocks_owned, row.original.type)  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'buy_price'">
                                    {{  unitPriceToGerman(row.original.buy_price, row.original.type)  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'purchase_date'">
                                    {{  formatDate(row.original.purchase_date)  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'days_since_purchase'">
                                    {{  numberToGerman(row.original.days_since_purchase,true)  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'yield_pa_since_purchase'">
                                    <span :title="getTitleForHL('yield_pa_since_purchase', row.original.yield_pa_since_purchase)" :class="[getClassForHL('yield_pa_since_purchase', row.original.yield_pa_since_purchase),
                                      getClassForAlert('yield_pa_since_purchase', row.original)]">
                                      {{  row.original.yield_pa_since_purchase != null ? numberToGerman(row.original.yield_pa_since_purchase,false,2) : '' }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'total_entry_value'">
                                    {{  numberToGerman(row.original.total_entry_value)  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'profit_loss_price'">
                                    <span :title="getTitleForHL('profit_loss_price', row.original.profit_loss_price)" :class="[getClassForHL('profit_loss_price', row.original.profit_loss_price),
                                      getClassForAlert('profit_loss_price', row.original)]">
                                      {{  numberToGerman(row.original.profit_loss_price)  }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'profit_loss_percentage'">
                                    <span :title="getTitleForHL('profit_loss_percentage', row.original.profit_loss_percentage)" :class="[getClassForHL('profit_loss_percentage', row.original.profit_loss_percentage),
                                      getClassForAlert('profit_loss_percentage', row.original)]">
                                      {{  numberToGerman(row.original.profit_loss_percentage, false, 2)  }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'bid'">
                                    <span :class="getClassForAlert('bid',row.original)"
                                      :data-symbol="row.original.wkn" data-field="bid" class="price_cell">
                                      {{  row.original.bid ? unitPriceToGerman(row.original.bid, row.original.type) : ''  }}
                                      </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'ask'">
                                    <span :data-symbol="row.original.wkn" data-field="ask" class="price_cell">
                                    {{  row.original.ask ? unitPriceToGerman(row.original.ask, row.original.type) : ''  }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'cap_strike'">
                                    {{  row.original.cap_strike ? (numberToGerman(row.original.cap_strike) || '') +' '+ (row.original.currency || '') : ''  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'cap_disco_os'">
                                    {{  row.original.cap_disco_os ? (numberToGerman(row.original.cap_disco_os) || '') +' '+ (row.original.currency || '') : ''  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'barrier_knockout'">
                                    {{  row.original.barrier_knockout ? (numberToGerman(row.original.barrier_knockout) || '') : ''  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'bonus_level'">
                                    {{  row.original.bonus_level ? (numberToGerman(row.original.bonus_level) || '') +' '+ (row.original.currency || '') : ''  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'profit_loss_target'">
                                    {{  row.original.profit_loss_target ? numberToGerman(row.original.profit_loss_target) : '' }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'profit_loss_target_pa'">
                                    {{  row.original.profit_loss_target_pa ? numberToGerman(row.original.profit_loss_target_pa, false, 2) : ''  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'profit_loss_target_per_day'">
                                    {{  row.original.profit_loss_target_per_day ? numberToGerman(row.original.profit_loss_target_per_day) : ''  }}
                                  </template>

                                  <!-- ((cap - underlyingPrice) / underlyingPrice) * 100 -->
                                  <template v-else-if="cell.column.id === 'distance_to_the_cap'">
                                      {{ numberToGerman(row.original.distance_to_the_cap) }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'total_value'">
                                    <span :title="getTitleForHL('total_value', row.original.total_value)" :class="getClassForHL('total_value', row.original.total_value)">
                                    {{  row.original.total_value ? numberToGerman(row.original.total_value) : '' }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'future_total_value'">
                                    <span :title="getTitleForHL('future_total_value', row.original.future_total_value)" :class="getClassForHL('future_total_value', row.original.future_total_value)">
                                      {{ formatFutureTotal(row.original.future_total_value) }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'position_percentage'">
                                    {{ numberToGerman(scopedPositionPercentage(row.original), false, 2)  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'position_target_percentage'">
                                    <Input v-model="row.original.position_target_percentage"
                                            @input="debounceUpdatePositionTarget(row.original, row.original.position_target_percentage)"
                                            type="number" min="0" :disabled="isSyncing"
                                            class="h-7 min-w-[80px]"/>
                                  </template>

                                  <template v-else-if="cell.column.id === 'notes'">
                                    <Input v-model="row.original.notes"
                                        @input="debounceUpdateNotes(row.original, row.original.notes)"
                                        :disabled="isSyncing" class="h-7 min-w-[80px]"/>
                                  </template>

                                  <template v-else-if="cell.column.id === 'currency_rate'">
                                    {{ currencyRateText(row.original.currency_rate) }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'underlying_isin'">
                                    <template v-if="row.original.underlying_isin">
                                      <a v-if="isinLink" :href="formattedISINLink(row.original.underlying_isin)" target="_blank"
                                          class="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                                          <StockInfoCard :wkn="row.original.underlying_isin" 
                                            :info="row.original" :columns="columnOrder" />
                                      </a>
                                      <template v-else>
                                        <StockInfoCard :wkn="row.original.underlying_isin" 
                                          :info="row.original" :columns="columnOrder" />
                                      </template>
                                    </template>
                                  </template>

                                  <template v-else-if="cell.column.id === 'underlying_price'">
                                    <span :data-symbol="row.original.wkn" data-field="underlying_price" class="price_cell">
                                      {{  row.original.underlying_price ? numberToGerman(getComparableUnderlyingPrice(row.original)) : '' }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'underlying_timestamp'">
                                    {{  formatTimestamp(row.original.underlying_timestamp)}}
                                  </template>

                                  <template v-else-if="cell.column.id === 'ratio'">
                                    {{  row.original.ratio ? formatRatio(row.original.ratio) : ''  }}
                                  </template>

                                  <template v-else-if="cell.column.id === 'timestamp'">
                                    {{  formatTimestamp(row.original.timestamp)}}
                                  </template>

                                  <template v-else-if="cell.column.id === 'valuation_date'">
                                    {{  formatDate(row.original.valuation_date)}}
                                  </template>

                                  <template v-else-if="cell.column.id === 'sideways_return_pa'">
                                    <span :title="getTitleForHL('sideways_return_pa', row.original.sideways_return_pa)" :class="[getClassForHL('sideways_return_pa', row.original.sideways_return_pa),
                                      getClassForAlert('sideways_return_pa', row.original)]">
                                      {{  row.original.sideways_return_pa ? numberToGerman(row.original.sideways_return_pa, false, 2) : '' }}
                                    </span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'peer_members'">
                                    <!-- Peers exist only for derivatives: shares, ETFs and funds get no subscription notice. -->
                                    <PeerLockedLink v-if="peerLocked && isDerivativeType(row.original.type)" />
                                    <PeerProductsCard v-else-if="!peerLocked && row.original.peer_members"
                                      :wkn="row.original.wkn" :peer_members="row.original.peer_members"
                                      :peer_switch="row.original.peer_switch" :stocks_owned="row.original.stocks_owned" />
                                  </template>

                                  <template v-else-if="cell.column.id === 'implied_volatility'">
                                    <span>{{ row.original.implied_volatility ? numberToGerman(row.original.implied_volatility, false, 2) : '' }}</span>
                                  </template>

                                  <template v-else-if="cell.column.id === 'actions'">
                                    <Button size="icon" variant="ghost" class="h-8 w-8" @click="openModal(row.original,'stock')"
                                      :aria-label="$t('set_alert')" :title="$t('set_alert')">
                                      <AlarmClockPlus class="h-4 w-4" />
                                    </Button>
                                  </template>
                                  
                                  <div v-else>
                                    <FlexRender :render="cell.column.columnDef.cell" :props="cell.getContext()" />
                                  </div>

                                </template>

                                </span>
                              </TableCell>
                            </TableRow>
                            
                            <!-- v-for="(item, index) in row.original.items" -->
                            <!-- group expanded lines -->
                            <TableRow v-if="row.original?.isGroup && row.getIsExpanded?.() && row.original?.items" 
                                v-for="(item, index) in visibleSubRows(row)"
                                :key="`${row.id}-sub-${accountPositionKey(item.original)}-${index}`"
                                class="group-child"
                                :class="{ 'group-child-last': index === visibleSubRows(row).length - 1 }"
                              >
                              <TableCell v-for="column in columns" :key="column.id"
                                :class="cellClass(column.id)" :style="stickyStyle(column.id)">
                                <template v-if="column.id === 'select'">
                                  <Button @click="removeItemFromGroup(row.original.id,item.original)" class="mr-2 h-8 w-8"
                                    size="icon" variant="ghost"
                                    :title="$t('delete_from_group')" :aria-label="$t('delete_from_group')">
                                    <X class="h-4 w-4 text-destructive" />
                                  </Button>
                                </template>

                                <!-- Same as the top-level cash line: only value, broker and account columns mean anything. -->
                                <template v-else-if="isCashRow(item.original)">
                                  <template v-if="column.id === 'stock_name'">{{ cashLabel(item.original) }}</template>
                                  <template v-else-if="column.id === 'wkn'">{{ cashBaseLabel(item.original) }}</template>
                                  <template v-else-if="column.id === 'total_entry_value' || column.id === 'total_value'">
                                    {{ numberToGerman(cashAmount(item.original)) }}
                                  </template>
                                  <template v-else-if="column.id === 'broker'">{{ item.original.broker }}</template>
                                  <template v-else-if="column.id === 'account'">{{ accountLabel(item.original.broker, item.original.account_id) }}</template>
                                  <template v-else>&nbsp;</template>
                                </template>

                                <!-- Same as the top-level combined line: per-account inputs live on the split view. -->
                                <template v-else-if="item.original.isCombined && column.id === 'stock_name'">
                                  {{ item.original.stock_name }}
                                  <Badge variant="secondary" class="ml-1 font-normal">
                                    {{ $t('accounts_selected', { count: item.original.combined_count }) }}
                                  </Badge>
                                </template>
                                <template v-else-if="item.original.isCombined && ['notes', 'position_target_percentage'].includes(column.id)">&nbsp;</template>

                                <template v-else-if="column.id === 'peer_members'">
                                  <PeerLockedLink v-if="peerLocked && isDerivativeType(item.original.type)" />
                                  <PeerProductsCard v-else-if="!peerLocked && item.original.peer_members"
                                    :wkn="item.original.wkn" :peer_members="item.original.peer_members"
                                    :peer_switch="item.original.peer_switch" :stocks_owned="item.original.stocks_owned" />
                                </template>

                                <!-- v-else-if: a plain v-if restarted the chain, so the select cell also fell through to FlexRender -->
                                <template v-else-if="column.id === 'isin'">
                                  <a v-if="isinLink" :href="formattedISINLink(item.original.isin)" target="_blank" class="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                                    <StockInfoCard :wkn="item.original.isin" 
                                      :info="item.original"  :columns="columnOrder" />
                                  </a>
                                  <template v-else>
                                    <StockInfoCard :wkn="item.original.isin"
                                      :info="item.original" :columns="columnOrder" />
                                  </template>
                                </template>

                                <template v-else-if="column.id === 'wkn'">
                                  <a v-if="wknLink" :href="formattedWKNLink(item.original.wkn)" target="_blank" class="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                                    <StockInfoCard :wkn="item.original.wkn"
                                      :info="item.original" :columns="columnOrder" />
                                  </a>
                                  <template v-else>
                                    <StockInfoCard :wkn="item.original.wkn" 
                                      :info="item.original" :columns="columnOrder" />
                                  </template>
                                </template>

                                <template v-else-if="column.id === 'underlying_isin'">
                                  <template v-if="item.original.underlying_isin">
                                    <a v-if="isinLink" :href="formattedISINLink(item.original.underlying_isin)" target="_blank" class="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                                      <StockInfoCard :wkn="item.original.underlying_isin" 
                                        :info="item.original" :columns="columnOrder" />
                                    </a>
                                    <template v-else>
                                      <StockInfoCard :wkn="item.original.underlying_isin" 
                                        :info="item.original" :columns="columnOrder" />
                                    </template>
                                  </template>
                                </template>

                                <template v-else-if="column.id === 'total_value'">
                                  {{  item.original.total_value ? numberToGerman(item.original.total_value) : ''  }}
                                </template>

                                <template v-else-if="column.id === 'future_total_value'">
                                  {{ formatFutureTotal(item.original.future_total_value) }}
                                </template>

                                <template v-else-if="column.id === 'type'">
                                  {{ item.original.type ? $t(item.original.type) : '' }}
                                </template>

                                <template v-else-if="column.id === 'stocks_owned'">
                                  {{  formatQuantity(item.original.stocks_owned, item.original.type)  }}
                                </template>

                                <template v-else-if="column.id === 'buy_price'">
                                  {{  unitPriceToGerman(item.original.buy_price, item.original.type)  }}
                                </template>

                                <template v-else-if="column.id === 'purchase_date'">
                                  {{  formatDate(item.original.purchase_date)  }}
                                </template>

                                <template v-else-if="column.id === 'days_since_purchase'">
                                  {{  numberToGerman(item.original.days_since_purchase,true)  }}
                                </template>

                                <template v-else-if="column.id === 'yield_pa_since_purchase'">
                                  {{  item.original.yield_pa_since_purchase != null ? numberToGerman(item.original.yield_pa_since_purchase,false,2) : '' }}
                                </template>

                                <template v-else-if="column.id === 'total_entry_value'">
                                  {{  numberToGerman(item.original.total_entry_value)  }}
                                </template>

                                <template v-else-if="column.id === 'profit_loss_price'">
                                    {{  numberToGerman(item.original.profit_loss_price)  }}
                                </template>

                                <template v-else-if="column.id === 'profit_loss_percentage'">
                                  {{  numberToGerman(item.original.profit_loss_percentage, false, 2)  }}
                                </template>

                                <template v-else-if="column.id === 'bid'">
                                  {{  item.original.bid ? unitPriceToGerman(item.original.bid, item.original.type) : ''  }}
                                </template>

                                <template v-else-if="column.id === 'ask'">
                                  {{  item.original.ask ? unitPriceToGerman(item.original.ask, item.original.type) : ''  }}
                                </template>

                                <template v-else-if="column.id === 'cap_strike'">
                                  {{  item.original.cap_strike ? (numberToGerman(item.original.cap_strike) || '') +' '+ (item.original.currency || '') : ''  }}
                                </template>

                                <template v-else-if="column.id === 'cap_disco_os'">
                                  {{  item.original.cap_disco_os ? (numberToGerman(item.original.cap_disco_os) || '') +' '+ (item.original.currency || '') : ''  }}
                                </template>
                                
                                <template v-else-if="column.id === 'valuation_date'">
                                  {{ formatDate(item.original.valuation_date) }}
                                </template>

                                <template v-else-if="column.id === 'implied_volatility'">
                                  {{ item.original.implied_volatility ? numberToGerman(item.original.implied_volatility, false, 2) : '' }}
                                </template>

                                <template v-else-if="column.id === 'profit_loss_target'">
                                  {{  item.original.profit_loss_target ? numberToGerman(item.original.profit_loss_target) : ''  }}
                                </template>

                                <template v-else-if="column.id === 'profit_loss_target_pa'">
                                  {{  item.original.profit_loss_target_pa ? numberToGerman(item.original.profit_loss_target_pa, false, 2) : ''  }}
                                </template>

                                <template v-else-if="column.id === 'profit_loss_target_per_day'">
                                  {{  item.original.profit_loss_target_per_day ? numberToGerman(item.original.profit_loss_target_per_day) : ''  }}
                                </template>
                                
                                <template v-else-if="column.id === 'distance_to_the_cap'">
                                    {{ numberToGerman(item.original.distance_to_the_cap) }}
                                </template>

                                <template v-else-if="column.id === 'position_percentage'">
                                  {{ numberToGerman(scopedPositionPercentage(item.original), false, 2)  }}
                                </template>

                                <template v-else-if="column.id === 'position_target_percentage'">
                                  <Input v-model="item.original.position_target_percentage"
                                      @input="debounceUpdatePositionTarget(item.original,item.original.position_target_percentage,row.original.id)"
                                      type="number" min="0" :disabled="isSyncing"
                                      class="h-7 min-w-[80px]"/>
                                </template>

                                <template v-else-if="column.id === 'notes'">
                                  <Input v-model="item.original.notes" @input="debounceUpdateNotes(item.original,item.original.notes,row.original.id)"
                                      :disabled="isSyncing" class="h-7 min-w-[80px]"/>
                                </template>

                                <template v-else-if="column.id === 'currency_rate'">
                                  {{ currencyRateText(item.original.currency_rate) }}
                                </template>

                                <template v-else-if="column.id === 'underlying_price'">
                                  {{  item.original.underlying_price ? numberToGerman(getComparableUnderlyingPrice(item.original)) : '' }}
                                </template>

                                <template v-else-if="column.id === 'underlying_timestamp'">
                                  {{  formatTimestamp(item.original.underlying_timestamp)}}
                                </template>

                                <template v-else-if="column.id === 'ratio'">
                                  {{  item.original.ratio ? formatRatio(item.original.ratio) : ''  }}
                                </template>

                                <template v-else-if="column.id === 'sideways_return_pa'">
                                    {{ numberToGerman(item.original.sideways_return_pa, false, 2) }}
                                </template>

                                <template v-else-if="column.id === 'timestamp'">
                                  {{  formatTimestamp(item.original.timestamp)}}
                                </template>

                                <template v-else-if="column.id === 'barrier_knockout'">
                                    {{ numberToGerman(item.original.barrier_knockout) }}
                                </template>
                                
                                <template v-else-if="column.id === 'bonus_level'">
                                    {{ numberToGerman(item.original.bonus_level) +' '+ (item.original.currency || '') }}
                                </template>

                                <template v-else-if="column.id === 'actions'">
                                  <Button size="icon" variant="ghost" class="h-8 w-8" @click="openModal(item.original,'stock')"
                                    :aria-label="$t('set_alert')" :title="$t('set_alert')">
                                    <AlarmClockPlus class="h-4 w-4" />
                                  </Button>
                                </template>

                                <template v-else>
                                  <FlexRender :render="column.cell"
                                        :props="{
                                          row: { 
                                            original: item,
                                            getValue: (columnId:any) => item.original[columnId],
                                            getIsSelected: () => false
                                          },
                                          column,
                                          getValue: () => item.original[column.id] // ✅ this is what some cell() functions expect
                                        }" />
                                </template>
                              </TableCell>
                            </TableRow>                          
                          </template>
                        </template>

                        <template v-if="isLoading">
                          <TableRow v-for="n of loadingRows" :key="n">
                          <TableCell v-for="col of columnOrder" :key="col" class="h-7"
                            :class="cellClass(col)" :style="stickyStyle(col)">
                              <Skeleton class="h-7 w-full min-w-[50px] rounded-md" /> 
                            </TableCell>
                          </TableRow>
                        </template>
                        

                        <TableRow v-if="!isLoading && table.getRowModel().rows?.length==0" class="hover:bg-transparent">
                          <TableCell :colspan="columnOrder.length">
                            <Empty v-if="globalFilterInput" compact message="no_results" description="try_a_different_search" />
                            <Empty v-else compact />
                          </TableCell>
                        </TableRow>


                      </TableBody>

                      <!-- Footer -->
                      <TableFooter v-if="!isLoading && table.getRowModel().rows?.length>0 && listTotal && Object.keys(listTotal).length" class="sticky bottom-0 z-5">
                        <tr v-if="isFilterActive" class="filtered-total-row">
                          <template v-for="header in table.getHeaderGroups()[0]!.headers"
                            :key="'filteredFoot'+header.id">
                            <TableCell :class="cellClass(header.id)" :style="stickyStyle(header.id)">
                              <template v-if="TOTAL_COLUMNS.includes(header.id)">
                                {{  numberToGerman(filteredTotal[header.id]) }}
                              </template>
                              <template v-else-if="header.id === 'sideways_return_pa'">
                                <span :title="$t('sideways_total_hint')">{{ numberToGerman(filteredTotal[header.id]) }} %</span>
                              </template>
                              <template v-else-if="WEIGHTED_COLUMNS.includes(header.id)">
                                <span :title="$t('weighted_avg_hint')">Ø {{ numberToGerman(filteredTotal[header.id]) }} %</span>
                              </template>
                              <template v-else-if="header.id === 'peer_members' && showPeerTotal(filteredTotal)">
                                <Badge variant="success" :title="$t('peer_switch_total_hint')" class="font-medium tabular-nums">+{{ numberToGerman(filteredTotal.peer_members, false, 2) }} €</Badge>
                              </template>
                              <template v-else-if="header.id === footerLabelColumn">
                                {{  $t('filtered_total') }} <span class="filtered-count">{{ filteredLeafRows.length }}</span>
                              </template>
                              <template v-else> &nbsp; </template>
                            </TableCell>
                          </template>
                        </tr>
                        <tr class="total-row">
                          <template v-for="header in table.getHeaderGroups()[0]!.headers"
                            :key="'foot'+header.id">

                            <TableCell :class="cellClass(header.id)" :style="stickyStyle(header.id)">
                              <!-- one v-if chain: separate v-ifs let the trailing v-else add a stray &nbsp; to every cell -->
                              <template v-if="TOTAL_COLUMNS.includes(header.id)">
                                {{  numberToGerman(listTotal[header.id]) }}
                              </template>
                              <template v-else-if="header.id === 'sideways_return_pa'">
                                <span :title="$t('sideways_total_hint')">{{ numberToGerman(listTotal[header.id]) }} %</span>
                              </template>
                              <template v-else-if="WEIGHTED_COLUMNS.includes(header.id)">
                                <span :title="$t('weighted_avg_hint')">Ø {{ numberToGerman(listTotal[header.id]) }} %</span>
                              </template>
                              <template v-else-if="header.id === 'peer_members' && showPeerTotal(listTotal)">
                                <Badge variant="success" :title="$t('peer_switch_total_hint')" class="font-medium tabular-nums">+{{ numberToGerman(listTotal.peer_members, false, 2) }} €</Badge>
                              </template>

                             <template v-else-if="header.id === 'actions'">
                              <Button size="sm" variant="outline" @click="openModal(listTotal,'total')">
                                <AlarmClockPlus class="h-4 w-4" /> {{ $t('set_alert') }}
                              </Button>
                            </template>
                            <template v-else-if="header.id === footerLabelColumn">
                              {{  $t('total') }}
                            </template>
                            <template v-else> &nbsp; </template>
                          </TableCell>
                        </template>
                      </tr>
                    </TableFooter>
                  </Table>
                    
                  </div>
                </div>

              </CardContent>
        </Card>
      
        <!-- alert create modal -->
        <Dialog v-model:open="isAlertModal">
          <DialogContent class="max-w-2xl">
            <div class="space-y-6">
              <DialogHeader>
                <DialogTitle>
                  {{ selectedItem?.stock_name }}
                </DialogTitle>
              </DialogHeader>
              
              <div class="flex flex-col">
                <Label for="alert_name" class="mb-1">
                  {{ $t('alert_name') }}
                </Label>
                <Input id="alert_name" v-model="alertForm.alert_name"  
                  :placeholder="$t('alert_name')" class="w-full" />
              </div>
              <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                <!-- Field -->
                <div class="flex flex-col">
                  <Label for="field" class="mb-1">
                    {{ $t('field') }}
                  </Label>
                  <Select v-model="alertForm.field" 
                  @update:modelValue="onAlertFieldChange($event)">
                    <SelectTrigger id="field" class="w-full">
                      <SelectValue :placeholder="$t('field')" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="option in fieldOptions" :key="option.value" :value="option.value">
                        {{ option.label }}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <span v-if="alertForm.field" class="mt-1 text-xs text-muted-foreground">
                    {{ alertValueText(selectedItem?.[alertForm.field], alertForm.field, selectedItem?.type) }}
                  </span>
                </div>
              
                <!-- Condition -->
                <div class="flex flex-col">
                  <Label for="condition" class="mb-1">
                    {{ $t('condition') }}
                  </Label>
                  <Select v-model="alertForm.condition">
                    <SelectTrigger id="condition" class="w-full">
                      <SelectValue :placeholder="$t('condition')" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="option in conditionOptions" :key="option.value" :value="option.value">
                        {{ option.label }}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              
                <!-- Alert Value -->
                <div class="flex flex-col">
                  <Label for="alertValue" class="mb-1">
                    {{ $t('alert_value') }}
                  </Label>
                  <Input id="alertValue" v-model.number="alertForm.alert_value" type="number"  
                  :placeholder="$t('alert_value')" class="w-full" />
                </div>
              </div>
              
      
              <DialogFooter>
                <Button variant="outline" @click="closeModal">
                  {{  $t('cancel') }}
                </Button>
                
                <Button v-if="selectedEditItem" @click="updateAlert(selectedEditItem.id)">
                  {{  $t('update')  }}
                </Button>
                <Button v-else @click="createAlert">
                  {{ $t('create') }}
                </Button>

              </DialogFooter>

            </div>
          </DialogContent>
        </Dialog>


        <!-- alert list modal -->
        <Dialog v-model:open="isOpenAlertList">
          <DialogContent class="max-w-5xl">
            <div class="space-y-6 ">
              <DialogHeader>
                <DialogTitle>
                  {{ $t('alerts') }}
                </DialogTitle>
              </DialogHeader>
              
              <div class="max-w-full overflow-x-auto">
                <div class="min-w-[720px] max-h-[60vh] overflow-y-auto rounded-md border">
                  <Table class="alerts-table">
                    <TableHeader>
                      <TableRow class="bg-muted sticky top-0 z-10">
                        <TableHead>{{ $t('alert_name') }}</TableHead>
                        <TableHead>{{ $t('type') }}</TableHead>
                        <TableHead>{{ $t('stock_name') }}</TableHead>
                        <TableHead>{{ $t('wkn') }}</TableHead>
                        <TableHead>{{ $t('field') }}</TableHead>
                        <TableHead>{{ $t('condition') }}</TableHead>
                        <TableHead>{{ $t('alert_value') }}</TableHead>
                        <TableHead>{{ $t('status') }}</TableHead>
                        <TableHead>{{ $t('action') }}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow v-for="alert in alerts" :key="alert.id">
                        <TableCell>{{ alert.alert_name }}</TableCell>
                        <TableCell>{{ $t(alert.type) }}</TableCell>
                        <TableCell>
                          {{ alert.stock_name }}
                          <Badge v-if="alert.combined" variant="secondary" class="ml-1 font-normal">
                            {{ $t('accounts_selected', { count: alert.combined_accounts?.length || 0 }) }}
                          </Badge>
                        </TableCell>
                        <TableCell>{{ alert.wkn }}</TableCell>
                        <TableCell>{{ $t(alert.field) }}</TableCell>
                        <TableCell>{{ conditionLabel(alert.condition) }}</TableCell>
                        <TableCell>{{ alertValueText(alert.alert_value, alert.field, alertRowType(alert)) }}</TableCell>
                        <TableCell>{{ alert.status==1 ? $t('completed') : $t('active') }}</TableCell>
                        <TableCell>
                          <Button @click="openEditAlert(alert.id)" size="icon" variant="ghost" class="mr-1 h-8 w-8"
                            :aria-label="$t('edit')" :title="$t('edit')">
                            <Pen class="w-4 h-4" />
                          </Button>
                          <Button @click="confirmDeleteAlert(alert.id)" variant="ghost" size="icon" class="h-8 w-8"
                            :aria-label="$t('delete')" :title="$t('delete')">
                            <Trash class="w-4 h-4 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>

                  <div v-if="alerts.length==0">
                    <Empty compact />
                  </div>
                    
                </div>
              </div>
              
      
            </div>
          </DialogContent>
        </Dialog>


        <AlertDialog :open="!!confirmState" @update:open="(open) => { if (!open) confirmState = null }">
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{{ confirmState?.title }}</AlertDialogTitle>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{{ $t('cancel') }}</AlertDialogCancel>
              <AlertDialogAction :class="buttonVariants({ variant: 'destructive' })" @click="runConfirm()">
                {{ $t('delete') }}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { onBeforeRouteLeave } from 'vue-router'

import { storage } from '#imports';
import Empty from '~/components/Empty.vue'
import StockInfoCard from '~/components/StockInfoCard.vue'
import AccountFilter from '~/components/AccountFilter.vue'
import CombineSwitch from '~/components/CombineSwitch.vue'
import PeerProductsCard from '~/components/PeerProductsCard.vue'
import PeerLockedLink from '~/components/PeerLockedLink.vue'
import DataTableFacetedFilter from '~/components/DataTableFacetedFilter.vue'
import { VueDraggableNext } from 'vue-draggable-next'

import type { ColumnFiltersState } from '@tanstack/vue-table';
 
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableFooter,
} from '@/components/ui/table'

import {
  FlexRender,
  useVueTable,
  getCoreRowModel,
  getSortedRowModel,
  getExpandedRowModel,
  getFilteredRowModel,
  getGroupedRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues
} from '@tanstack/vue-table'

import { valueUpdater } from '~/lib/utils'
import { Checkbox } from '@/components/ui/checkbox'
import { Button, buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Card, CardContent, CardHeader } from '@/components/ui/card';

import { Label } from '@/components/ui/label'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";

import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'

import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

import { getApiKey, apiBaseUrl, apiKey, apiAuthFailed, apiKeyLoaded, fetchFeed, fetchApiUsage, isApiRateLimited, numberToGerman, unitPriceToGerman, formatRatio, formatTimestamp, formatDate, getLatestData, chunkArray, deepCloneReactiveData, isFeedBlocked, daysUntilMarketOpen, saveDailyTotal, getComparableUnderlyingPrice, todayIso, currencyRateText, isDerivativeType, isFeedExcludedType, formatQuantity } from '~/utils/helper';

import { 
  getPriceData,
  getUnderlyingPriceData,
  getCurrencyRate,
  calculateLatestMainListData,
  abortPriceRequests,
  mainListSetField,
  mainListWriteChanges,
  getPeerSwitchData,
  reloadBlockedNotice,
} from '~/utils/price-data-utils'
import { onPricesDue } from '~/utils/price-refresh-utils'
import { TOTAL_COLUMNS, WEIGHTED_COLUMNS, CONDITION_KEYS, alertValueText, alertMatchesRow, alertSameAccounts, alertCombinedRow, sumTotals, computeGroupTotals, alertRequestNotifications } from '~/utils/alert-utils'

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

import {useI18n} from "vue-i18n";
// Not lodash: its CommonJS build is not tree-shaken and ships Function("return this"), which AMO flags as eval.
import { useDebounceFn as debounce, useNow } from '@vueuse/core';
import { toast } from '@/components/ui/toast';
import { downloadCsv, downloadXlsx, fileTimestamp } from '~/utils/export-utils';

import { sortableHeader } from '~/utils/table-utils';
import { columnLabelOf, columnLabelsGet, columnLabelSave, columnLabelsWatch, columnExportNames } from '~/utils/column-label-utils';
import { ListFilter, Trash, X, Search, Download, RefreshCcw, AlarmClockPlus, Pen, File, FileSpreadsheet, Pencil, Save, ChevronRight, Pin, Lock, RotateCcw, Check } from 'lucide-vue-next';

const { t, locale } = useI18n();
document.title = t('list');

// native alert() blocked the page and was English-only; these now go through toast + i18n
const MSG_SELECT_TWO_TO_GROUP = 'select_two_to_group';
const MSG_GROUP_NOT_FOUND = 'group_not_found';
const MSG_ITEM_NOT_FOUND_IN_GROUP = 'item_not_found_in_group';
const notifyError = (key: string) => toast({ title: t(key), variant: 'destructive' });

// one shared confirm dialog for destructive row actions (delete alert, remove group)
const confirmState = ref<any>(null);
// Kept outside confirmState: AlertDialogAction closes the dialog (clearing confirmState) before its @click runs.
let pendingConfirm: (() => any) | null = null;
const askConfirm = (title: string, action: () => any) => { pendingConfirm = action; confirmState.value = { title }; };
const runConfirm = async () => {
  const action = pendingConfirm;
  pendingConfirm = null;
  confirmState.value = null;
  if (action) await action();
};


const safeJsonGet = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

const onDragEnd = (event:any) => {
  const { oldIndex, newIndex } = event

  if (oldIndex === newIndex) return // No change, exit

  
  //Get Only Visible Columns
  const visibleColumns = table.getAllColumns()
    .filter(col => col.getIsVisible())
    .map(col => col.id)
    
  //Reorder the visible columns
  const movedColumn = visibleColumns.splice(oldIndex, 1)[0] // Remove dragged column
  visibleColumns.splice(newIndex, 0, movedColumn!) // Insert at new position


  //Update Full Column Order
  columnOrder.value = columnOrder.value.filter(colId => visibleColumns.includes(colId)) // Keep only visible ones
}


const nonDraggableColumns = ['select', 'actions']

function onMoveColumn(evt:any) {
  const draggedColumnId = columnOrder.value[evt.draggedContext.index]!
  const targetIndex = evt.relatedContext?.index
  // slot 0 belongs to the pinned select column
  if (targetIndex === 0) return false
  // pinned columns must stay one block right after select, or their left offsets overlap
  const isPinned = stickyColumns.value.includes(draggedColumnId)
  if (targetIndex !== undefined && isPinned !== (targetIndex <= pinnedColumns.value.length)) return false
  return !nonDraggableColumns.includes(draggedColumnId)
}

// Save column visibility changes
const saveColumnVisibility = () => {
  localStorage.setItem('columnOrder', JSON.stringify(columnOrder.value));
};

const rowSelection = ref<any>({})

const toggleColumn = (colId:any, isVisible:any) => {
  if (isVisible) {
    columnOrder.value.push(colId);
  } else {
    columnOrder.value = columnOrder.value.filter(id => id !== colId);
    stickyColumns.value = stickyColumns.value.filter(id => id !== colId);
  }
  saveColumnVisibility();
};

const toggleSticky = (colId: string) => {
  stickyColumns.value = stickyColumns.value.includes(colId)
    ? stickyColumns.value.filter(id => id !== colId)
    : [...stickyColumns.value, colId];
  columnOrder.value = withPinnedFirst(columnOrder.value);
};

const columnSearch = ref('');
const menuOrder = ref<string[]>([]);
const menuPinned = ref<string[]>([]);

// snapshot on open so a toggled or pinned item doesn't jump away from under the cursor
const onColumnMenuOpen = (open: boolean) => {
  if (open) {
    const hidden = Object.keys(allColumns).filter(id => !columnOrder.value.includes(id));
    menuOrder.value = [...columnOrder.value, ...hidden].filter(id => id !== 'select');
    menuPinned.value = [...pinnedColumns.value];
  } else {
    columnSearch.value = '';
    editingColId.value = '';
  }
};

const editingColId = ref('');
const editingLabel = ref('');
const startColumnRename = (colId:string) => {
  editingColId.value = colId;
  editingLabel.value = colLabel(colId);
};
const focusOnMount = (el:any) => { if (el) nextTick(() => (el.$el ?? el).focus?.()); };
// Enter then blur both land here; the guard keeps the second call from saving twice.
const saveColumnLabel = async () => {
  const colId = editingColId.value;
  if (!colId) return;
  editingColId.value = '';
  await columnLabelSave(colId, editingLabel.value, t(colId));
};

const menuColumns = computed(() => {
  const query = columnSearch.value.trim().toLowerCase();
  if (!query) return menuOrder.value;
  return menuOrder.value.filter(id => `${colLabel(id)} ${t(id)}`.toLowerCase().includes(query));
});

const menuSections = computed(() => [
  { key: 'pinned_columns', ids: menuColumns.value.filter(id => menuPinned.value.includes(id)) },
  { key: 'columns', ids: menuColumns.value.filter(id => !menuPinned.value.includes(id)) },
].filter(section => section.ids.length));


const brokerOptions = computed(() => {
  const set = new Set<any>()
  const column = table?.getColumn('broker')
  if (column?.getFacetedUniqueValues) {
    column.getFacetedUniqueValues().forEach((_count, value) => {
      if (value !== undefined && value !== null && value !== "") {
        set.add(value)
      }
    })
  }
  return Array.from(set).sort();
});

// Same value vocabulary as the Home picker, so the shared preference maps straight on.
const onAccountFilterChange = async () => {
  await calculateTotals();
};

// Selection is keyed per account; after a flip those rows may not be on screen at all.
const onCombineChange = () => {
  rowSelection.value = {};
};

watch(accountsVersion, async () => {
  // Controllers pile up in the module-level array otherwise; only cancel empties it.
  cancellAllRequests();
  await getLatestData();
  await getLatestMainListData();
});

const typeOptions = computed(() => {
  const set = new Set<any>()
  const column = table?.getColumn('type')
  if (column?.getFacetedUniqueValues) {
    column.getFacetedUniqueValues().forEach((_count, value) => {
      if (value !== undefined && value !== null && value !== "") {
        set.add(value)
      }
    })
  }
  return Array.from(set).sort();
});

const issuerOptions = computed(() => {
  const set = new Set<any>()
  const column = table?.getColumn('issuer')
  if (column?.getFacetedUniqueValues) {
    column.getFacetedUniqueValues().forEach((_count, value) => {
      if (value !== undefined && value !== null && value !== "") {
        set.add(value)
      }
    })
  }
  return Array.from(set).sort();
});

// Must match getRowId exactly: rowSelection is keyed by whatever that returns.
// A combined row has no account; its sorted child keys are its own, so it stays two rows across group and top level, and survives a reorder.
const tableRowKey = (row:any) => row?.isGroup ? row.id
  : row?.isCombined ? `combined|${[...(row.combined_keys || [])].sort().join(',')}` : accountRowKey(row);

const groupAwareRowFilter = (row:any, columnId:any, filterValues:any) => {
  const original = row.original
  if (!filterValues?.length) return true

  if (original?.isGroup) {
    // accessorFn columns (account) have no matching property on the raw child rows,
    // so a plain item[columnId] lookup is undefined and drops every group.
    const accessor = (allColumns as any)[columnId]?.accessorFn;
    return original.items?.some((item: any) =>
      filterValues.includes(accessor ? accessor(item) : item[columnId])
    )
  }

  return filterValues.includes(row.getValue(columnId))
}

const isStocksOwnedVisible = (item: any) =>
  item?.stock_name === 'Cash' || !!Number(item?.stocks_owned)

const hideZeroStocksFilter = (row:any, _columnId:any, filterValues:any) => {
  if (!filterValues?.length) return true
  if (!filterValues.includes('hideZero')) return true

  const original = row.original
  if (original?.isGroup) {
    return original.items?.some(isStocksOwnedVisible) ?? false
  }
  return isStocksOwnedVisible(original)
}

// A group passes a column filter when any child does, so the children need the same filters or non-matches show.
function visibleSubRows(row:any) {
  const subRows = row?.subRows ?? []
  return subRows.filter((sub:any) => columnFilters.value.every((f:any) => {
    const fn = allColumns[f.id]?.filterFn
    return typeof fn !== 'function' || fn(sub, f.id, f.value)
  }))
}


const allColumns:any = {
  select: {
    id: 'select',
    enableSorting: false,
    enableHiding: false,
    header: ({ table }:any) =>
      h(Checkbox, {
        'modelValue': table.getIsAllPageRowsSelected(),
        'onUpdate:modelValue': (value: any) => table.toggleAllPageRowsSelected(!!value),
        'ariaLabel': t('select_all'),
      }),
    cell: ({ row }:any) =>
      h(Checkbox, {
        'modelValue': row.original.depth ? row.original.getIsSelected() : row.getIsSelected(),
        'onUpdate:modelValue': (value: any) => {
          if(row.original.depth){
            row.original.toggleSelected(!!value);
          }else{
            row.toggleSelected(!!value);
          }
        },
        'ariaLabel': t('select_row'),
      }),
  },
  
  account: {
    id: 'account',
    accessorFn: (row:any) => accountKeyOf(row),
    defaultVisible: false,
    cell: (info:any) => accountLabel(info.row.original.broker, info.row.original.account_id),
    // No faceted filter here on purpose: the toolbar AccountFilter is the single
    // control, and a second one would stack a separate filter on top of it.
    header: ({ column }:any) => getSortingHeader(column, "account"),
  },

  broker: {
    accessorKey: 'broker',
    id: 'broker',
    cell: (info:any) => info.getValue(),
    header: ({ column }:any) =>
      h("div", { class: "flex items-center gap-2" }, [
        getSortingHeader(column, "broker"),
        h(DataTableFacetedFilter, {
          column,
          title: colLabel("broker"),
          options: brokerOptions.value.map(item => ({
            label: item, value: item,
          })),
        }),
    ]),
    filterFn: groupAwareRowFilter,
  },
  stock_name: { accessorKey: 'stock_name', id: 'stock_name', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'stock_name') },
  
  isin: { accessorKey: 'isin', id: 'isin', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'isin') },
  wkn: { accessorKey: 'wkn', id: 'wkn', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'wkn') },
  
  type: { 
    accessorKey: 'type', id: 'type', 
    cell: (info:any) => info.getValue(), 
    header: ({ column }:any) =>
      h("div", { class: "flex items-center gap-2" }, [
        getSortingHeader(column, "type"),
        h(DataTableFacetedFilter, {
          column,
          title: colLabel("type"),
          options: typeOptions.value.map(type => ({
            label: t(type), value: type,
          })),
        }),
    ]),
    filterFn: groupAwareRowFilter,
  },

  stocks_owned: {
    accessorKey: 'stocks_owned',
    id: 'stocks_owned',
    cell: (info:any) => info.getValue(),
    header: ({ column }:any) =>
      h("div", { class: "flex items-center gap-2" }, [
        getSortingHeader(column, "stocks_owned"),
        h(DataTableFacetedFilter, {
          column,
          title: colLabel("stocks_owned"),
          options: [{ label: t('hide_zero_stocks_owned'), value: 'hideZero' }],
        }),
      ]),
    filterFn: hideZeroStocksFilter,
  },
  buy_price: { accessorKey: 'buy_price', id: 'buy_price', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'buy_price') },
  purchase_date: { accessorKey: 'purchase_date', id: 'purchase_date', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'purchase_date') },
  days_since_purchase: { accessorKey: 'days_since_purchase', id: 'days_since_purchase', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'days_since_purchase') },
  yield_pa_since_purchase: { accessorKey: 'yield_pa_since_purchase', id: 'yield_pa_since_purchase', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'yield_pa_since_purchase') },
  total_entry_value: { accessorKey: 'total_entry_value', id: 'total_entry_value', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'total_entry_value') },
  profit_loss_price: { accessorKey: 'profit_loss_price', id: 'profit_loss_price', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'profit_loss_price')  },
  profit_loss_percentage: { accessorKey: 'profit_loss_percentage', id: 'profit_loss_percentage', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'profit_loss_percentage') },
  profit_loss_target_per_day: { accessorKey: 'profit_loss_target_per_day', id: 'profit_loss_target_per_day', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'profit_loss_target_per_day') },

  issuer: { 
    accessorKey: 'issuer', id: 'issuer', 
    cell: (info:any) => info.getValue(), 
    header: ({ column }:any) =>
      h("div", { class: "flex items-center gap-2" }, [
        getSortingHeader(column, "issuer"),
        h(DataTableFacetedFilter, {
          column,
          title: colLabel("issuer"),
          options: issuerOptions.value.map(item => ({
            label: item, value: item,
          })),
        }),
    ]),
    filterFn: groupAwareRowFilter,
  },
  
  bid: { accessorKey: 'bid', id: 'bid', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'bid_price')  },
  ask: { accessorKey: 'ask', id: 'ask', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'ask_price')  },
  timestamp: { accessorKey: 'timestamp', id: 'timestamp', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'timestamp') },
  total_value: { accessorKey: 'total_value', id: 'total_value', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'total_value')  },
  
  future_total_value: { accessorKey: 'future_total_value', id: 'future_total_value', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'future_total_value')  },
  underlying_isin: { accessorKey: 'underlying_isin', id: 'underlying_isin', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'underlying')  },
  underlying_name: { accessorKey: 'underlying_name', id: 'underlying_name', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'underlying_name')  },
  underlying_price: { accessorKey: 'underlying_price', id: 'underlying_price', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'underlying_price')  },
  underlying_timestamp: { accessorKey: 'underlying_timestamp', id: 'underlying_timestamp', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'timestamp_underlying')  },
  
  // Feed sends cash/physical/unknown; unknown stays empty.
  settlement: { accessorKey: 'settlement', id: 'settlement', cell: (info:any) => {
    const v = String(info.getValue() ?? '').trim().toLowerCase();
    return v === 'physical' ? t('dc_physical') : v === 'cash' ? t('dc_cash') : '';
  }, header: ({ column }:any) => getSortingHeader(column, 'settlement')  },
  quanto2: { accessorKey: 'quanto2', id: 'quanto2', cell: (info:any) => info.getValue() ? t(info.getValue()) : '', header: ({ column }:any) => getSortingHeader(column, 'quanto')  },
  ratio: { accessorKey: 'ratio', id: 'ratio', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'ratio') },
  
  cap_strike: { accessorKey: 'cap_strike', id: 'cap_strike', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'cap_strike')  },
  cap_disco_os: { accessorKey: 'cap_disco_os', id: 'cap_disco_os', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'cap_disco_os')  },
  profit_loss_target: { accessorKey: 'profit_loss_target', id: 'profit_loss_target', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'profit_loss_target')  },
  profit_loss_target_pa: { accessorKey: 'profit_loss_target_pa', id: 'profit_loss_target_pa', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'profit_loss_target_pa')  },
  distance_to_the_cap: { accessorKey: 'distance_to_the_cap', id: 'distance_to_the_cap', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'distance_to_the_cap') },
  position_percentage: { accessorKey: 'position_percentage', id: 'position_percentage', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'position_percentage') },
  position_target_percentage: { accessorKey: 'position_target_percentage', id: 'position_target_percentage', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'position_target_percentage') },
  notes: { accessorKey: 'notes', id: 'notes', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'notes') },
  currency_rate: { accessorKey: 'currency_rate', id: 'currency_rate', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'currency_rate') },

  valuation_date: { accessorKey: 'valuation_date', id: 'valuation_date', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'valuation_date') },
  sideways_return_pa: { accessorKey: 'sideways_return_pa', id: 'sideways_return_pa', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'sideways_return_pa') },
  pe_ratio: { accessorKey: 'pe_ratio', id: 'pe_ratio', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'pe_ratio')  },
  dividend_yield: { accessorKey: 'dividend_yield', id: 'dividend_yield', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'dividend_yield')  },
  market_cap: { accessorKey: 'market_cap', id: 'market_cap', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'market_cap')  },
  barrier_knockout: { accessorKey: 'barrier_knockout', id: 'barrier_knockout', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'barrier_knockout') },
  bonus_level: { accessorKey: 'bonus_level', id: 'bonus_level', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'bonus_level') },
  coupon: { accessorKey: 'coupon', id: 'coupon', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'coupon') },
  
  omega: { accessorKey: 'omega', id: 'omega', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'omega') },
  theta: { accessorKey: 'theta', id: 'theta', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'theta') },
  vega: { accessorKey: 'vega', id: 'vega', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'vega')  },

  peer_members: { accessorKey: 'peer_members', id: 'peer_members', cell: (info:any) => info.getValue(), header: ({ column }:any) => peerLocked.value ? lockedHeader('peer_members') : getSortingHeader(column, 'peer_members')  },
  implied_volatility: { accessorKey: 'implied_volatility', id: 'implied_volatility', cell: (info:any) => info.getValue(), header: ({ column }:any) => getSortingHeader(column, 'implied_volatility')  },
  
}


const sorting = ref<any[]>([
])

const setSorting = (sortingUpdater:any) => {
  const newSortVal = sortingUpdater(sorting.value)
  sorting.value = newSortVal;
  // save sort state
  localStorage.setItem("tableSortState", JSON.stringify(newSortVal));
}

const defaultColumnOrder = Object.keys(allColumns).filter(colId => allColumns[colId].defaultVisible !== false);
// Removed columns must not linger as headerless cells from an older saved order.
const storedOrder = safeJsonGet<string[]>('columnOrder', defaultColumnOrder).filter(id => id === 'select' || id in allColumns);

const stickyColumns = ref(safeJsonGet<string[]>('stickyColumns', ['wkn']));

// sticky lefts are summed widths, so select and the pinned columns must be the leading block
function withPinnedFirst(order: string[]) {
  const rest = order.filter(id => id !== 'select');
  return ['select', ...rest.filter(id => stickyColumns.value.includes(id)), ...rest.filter(id => !stickyColumns.value.includes(id))];
}

const columnOrder = ref(withPinnedFirst(storedOrder));

const pinnedColumns = computed(() => columnOrder.value.filter(id => stickyColumns.value.includes(id)));
const stickyLeft = ref<Record<string, number>>({});

const TEXT_COLUMNS = ['account', 'broker', 'stock_name', 'isin', 'wkn', 'type', 'issuer', 'underlying_isin', 'underlying_name', 'peer_members', 'notes'];

const cellClass = (colId: string, z = 'z-1') => {
  const align = TEXT_COLUMNS.includes(colId) ? 'col-text' : '';
  if (colId !== 'select' && !pinnedColumns.value.includes(colId)) return align;
  const isLast = colId === (pinnedColumns.value.at(-1) ?? 'select');
  return `sticky_column ${z} ${align}${isLast ? ' sticky_column_last' : ''}`;
};

const dt = ref<HTMLElement | null>(null);
const isScrolledX = ref(false);
const isFooterFloating = ref(false);

// The fade above the total hides half-cut rows; at the scroll end it would fade the real last row instead.
const updateFooterFloating = () => {
  const el = dt.value;
  isFooterFloating.value = !!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
};

// the frozen-edge shadow only means something once columns slide underneath it
const onTableScroll = (event: Event) => {
  isScrolledX.value = (event.target as HTMLElement).scrollLeft > 0;
  updateFooterFloating();
};

// Rows loading, filtering or a window resize change the overflow without any scroll event.
let footerObserver: ResizeObserver | null = null;
onMounted(() => {
  footerObserver = new ResizeObserver(updateFooterFloating);
  if (dt.value) footerObserver.observe(dt.value);
  const table = document.getElementById('table_list');
  if (table) footerObserver.observe(table);
});
onBeforeUnmount(() => footerObserver?.disconnect());

const stickyStyle = (colId: string) => {
  if (colId !== 'select' && !pinnedColumns.value.includes(colId)) return undefined;
  return { left: `${stickyLeft.value[colId] ?? 0}px` };
};

let stickyObserver: ResizeObserver | null = null;

function updateStickyOffsets() {
  const offsets: Record<string, number> = {};
  let left = 0;
  for (const colId of ['select', ...pinnedColumns.value]) {
    const th = document.querySelector<HTMLElement>(`#table_list thead th[data-col="${colId}"]`);
    offsets[colId] = left;
    left += th?.offsetWidth ?? 0;
  }
  stickyLeft.value = offsets;
}

// header widths change once prices load, so re-measure on resize, not just on reorder
function observeStickyHeaders() {
  stickyObserver?.disconnect();
  stickyObserver ??= new ResizeObserver(updateStickyOffsets);
  for (const colId of ['select', ...pinnedColumns.value]) {
    const th = document.querySelector(`#table_list thead th[data-col="${colId}"]`);
    if (th) stickyObserver.observe(th);
  }
  updateStickyOffsets();
}

watch([columnOrder, stickyColumns], () => nextTick(observeStickyHeaders), { deep: true });

watch(stickyColumns, (newVal) => {
  localStorage.setItem('stickyColumns', JSON.stringify(newVal));
}, { deep: true });

const columns = computed(() => columnOrder.value.map(colId => allColumns[colId]))

const expanded = ref(safeJsonGet<Record<string, boolean>>('tableExpanded', {}));
let isFirstLoad = false;
function setExpanded(updater:any) {
  if(isFirstLoad && updater){
    valueUpdater(updater, expanded); // your helper
    localStorage.setItem('tableExpanded', JSON.stringify(expanded.value));
  }
}

// filter
const globalFilter = ref('');
const globalFilterInput = ref('');
const applyDebouncedFilter = debounce((val) => {
  globalFilter.value = val;
}, 300);

watch(globalFilterInput, (val) => {
  applyDebouncedFilter(val);
});


const searchableColumns = [
  'stock_name',
  'isin','wkn',
  'type','underlying_name',
  'issuer','broker'
];

// Scope by account here rather than through the table's account column: that column
// is defaultVisible:false, so it is absent from `columns` and getColumn() returns
// undefined until the user enables it. Groups are filtered by their children.
const accountScopedData = computed(() => {
  if (accountViewIsAll()) return listData.value;
  return listData.value
    .map(entry => {
      if (!entry.isGroup) return accountViewFilter([entry]).length ? entry : null;
      const items = accountViewFilter(entry.items || []);
      return items.length ? { ...entry, items } : null;
    })
    .filter(Boolean);
});

// After scoping, so only accounts in view merge. Display only: nothing downstream of this
// computed may be written back to LIST_DATA, or per-account notes and cost bases are lost.
const combinedData = computed(() => {
  if (!accountViewCombined.value) return accountScopedData.value;
  // Inside groups too, or a group holding both accounts of a product shows it twice; totals still read the raw items.
  return accountCombineRows(accountScopedData.value)
    .map((entry:any) => entry.isGroup ? { ...entry, items: accountCombineRows(entry.items) } : entry);
});

//filter with row, group sub rows and also column filter
const newFilteredData = computed(() => {
  const term = globalFilter.value?.toLowerCase()?.trim()
  if (!term) return combinedData.value
  return combinedData.value
    .map(entry => {
      if (!entry.isGroup) {
        //Filter standalone rows
        const matches = searchableColumns.some(col =>
          String(entry[col] || '').toLowerCase().includes(term)
        )
        return matches ? entry : null
      }

      //Handle groups
      if (String(entry.group_name || '').toLowerCase().includes(term)) return entry

      const matchedItems = entry.items.filter((item:any) =>
        searchableColumns.some(col =>
          String(item[col] || '').toLowerCase().includes(term)
        )
      )

      if (matchedItems.length > 0) {
        return {
          ...entry,
          items: matchedItems, // keep only matching children
        }
      }

      return null // drop group if no match
    })
    .filter(Boolean) // remove nulls
});


const columnFilters = ref<ColumnFiltersState>([])
const mainListData = ref<any[]>([]);
const listData = ref<any[]>([]);

// Saves the list (groups, notes, targets) so it survives a reload.
const persistListData = async () => {
  await storage.setItem('local:LIST_DATA', deepCloneReactiveData(listData.value));
};


const table = useVueTable({
  get data() {
    return newFilteredData.value
  },
  get columns() { return columnOrder.value.map(colId => allColumns[colId]) },
  state: {
    get sorting() {return sorting.value },
    get rowSelection() { return rowSelection.value },
    get expanded() { return expanded.value },
    // no globalFilter here: newFilteredData already searches, and TanStack's pass drops every row when a group is first
    get columnFilters() { return columnFilters.value },
  },
  onSortingChange: setSorting,
  onExpandedChange: setExpanded,
  getCoreRowModel: getCoreRowModel(),
  getGroupedRowModel: getGroupedRowModel(),
  getSortedRowModel: getSortedRowModel(),
  onRowSelectionChange: updaterOrValue => valueUpdater(updaterOrValue, rowSelection),
  onColumnFiltersChange: updaterOrValue => valueUpdater(updaterOrValue, columnFilters),
  getFilteredRowModel: getFilteredRowModel(),
  getFacetedRowModel: getFacetedRowModel(),
  getFacetedUniqueValues: getFacetedUniqueValues(),
  getRowId: row => tableRowKey(row),
  getExpandedRowModel: getExpandedRowModel(),
  autoResetExpanded: false,
  getRowCanExpand: (row:any) => !!row.items || row.original.isGroup,
  getSubRows: row => row.isGroup ? row.items : [],
  debugTable: false,

  enableSubRowSelection: true,
});

const groupName = ref('');
const currentRow = ref<any>(null);
const selectedGroup = ref<any>(null);
const selectedProducts = ref<any[]>([]);

// Combined rows are not stored, so a selected one stands in for the account rows it was built from.
const selectedCombinedRows = (selectedIds:Set<string>) => combinedData.value
  .flatMap((entry:any) => entry.isGroup ? (entry.items || []) : [entry])
  .filter((row:any) => row.isCombined && selectedIds.has(tableRowKey(row)));

watch(rowSelection, (newVal) => {
  const selectedIds = new Set(Object.keys(newVal));
  const combinedSelected = selectedCombinedRows(selectedIds);
  for (const row of combinedSelected) {
    for (const key of row.combined_keys || []) selectedIds.add(key);
  }

  selectedProducts.value = [];
  listData.value.map(item => {
    if (selectedIds.has(tableRowKey(item))){
      selectedProducts.value.push(item);
    };

    //items
    if (item.items?.length) {
      item.items.filter((sub:any) =>{
        if(selectedIds.has(tableRowKey(sub))){
          selectedProducts.value.push(sub);
        }
      });
    }
  });
  
  // Cash has no wkn, so name it by its label or a cash-only group gets the name ", ".
  const wknValues = selectedProducts.value.map(item => isCashRow(item) ? cashLabel(item) : item.wkn);
  // Deduped: a combined row brings the same wkn once per account.
  groupName.value = [...new Set(wknValues)].join(', ');

  // A single combined pick alerts on the combined position, not on its first account.
  currentRow.value = Object.keys(newVal).length === 1 && combinedSelected.length === 1
    ? combinedSelected[0] : selectedProducts.value[0];
});

// Watch Column Order and Save Changes
watch(columnOrder, (newOrder) => {
  const normalized = withPinnedFirst(newOrder)
  if (normalized.some((id, i) => id !== newOrder[i])) {
    columnOrder.value = normalized
    return
  }
  localStorage.setItem('columnOrder', JSON.stringify(newOrder))
}, { deep: true })


const allGroups = computed(() => {
  return listData.value?.filter(item => item.isGroup) ?? [];
});

const removeGroupWithEmptyItems = ()=>{
  // Remove group if items array is empty
  listData.value = listData.value.filter(item => {
    if (item.isGroup && (!item.items || item.items.length === 0)) return false;
    return true;
  });
}

const combineRows = async () => {
  if(selectedGroup.value){
    const groupIndex = listData.value.findIndex(g => g.id === selectedGroup.value);
    if (groupIndex !== -1) {
      const existingGroup = listData.value[groupIndex];
      
      // Ensure group has items array
      if (!existingGroup.items) existingGroup.items = [];

      // Push only base items (no nested groups)
      // Select-all also ticks the group's own children; without this they are pushed in a second time.
      const seen = new Set(existingGroup.items.map((item:any) => accountRowKey(item)));
      const newItems = selectedProducts.value.filter(item => !item.isGroup)
        .filter(item => !seen.has(accountRowKey(item)) && seen.add(accountRowKey(item)))
        .map(({ items, ...rest }) => rest);
      existingGroup.items.push(...newItems);

      // Remove the selected products from the top-level list

      listData.value = listData.value.map(item => {
        if (item.id === selectedGroup.value) return item;
        
        // Remove selected sub-items from items array
        if (item.items?.length) {
          item = { ...item,
            items: item.items.filter(
              (sub:any) => !selectedProducts.value.some(p => accountRowKey(p) === accountRowKey(sub)))
          };
        }

        // Remove top-level selected items
        if (!item.items && selectedProducts.value.some(p => accountRowKey(p) === accountRowKey(item))) {
          return null;
        }

        return item;

      }).filter(Boolean);

      // Replace updated group in the list
      listData.value[groupIndex] = { ...existingGroup };
      removeGroupWithEmptyItems();
    }
  }else{
    
    if (selectedProducts.value.length < 2) {
      notifyError(MSG_SELECT_TWO_TO_GROUP);
      return
    }

    const groupedRow = {
      id: crypto.randomUUID(),
      group_name: groupName.value,
      isGroup: true,
      items: selectedProducts.value.filter(item => !item.isGroup)
        .map(({ items, ...rest }) => rest),
    };


    const flatRows = listData.value.map(item => {
      const mainSelected = selectedProducts.value.some(
        p => accountRowKey(p) === accountRowKey(item)
      );
      if (mainSelected) return null;
      
      if (item.items?.length) {
        const remainingItems = item.items.filter(
          (sub:any) => !selectedProducts.value.some(p => accountRowKey(p) === accountRowKey(sub)) 
        );
        return remainingItems.length > 0 ? { ...item, items: remainingItems } : null;
      }
      return item;
    }).filter(Boolean);


    // Set new listData with grouped + remaining
    listData.value = [groupedRow, ...flatRows];
    removeGroupWithEmptyItems();
  }
  
  // Clear selection
  clearRowSelecttion();
  
  await persistListData();
  
}

const editGroupId = ref(0);
const editGroupName = ref<any>(0);
const editGroup = (groupId:any)=>{
  editGroupId.value = groupId;
  const groupIndex = listData.value.findIndex(item => item.id === groupId && item.isGroup);
  if (groupIndex === -1) {
    notifyError(MSG_GROUP_NOT_FOUND);
    return;
  }
  
  let currentItem = listData.value[groupIndex];
    if(currentItem){
      editGroupName.value = currentItem.group_name; 
  }
}

const updateGroup = async (groupId:any) => {
  
  // Find the group by the groupId
  const groupIndex = listData.value.findIndex(item => item.id === groupId && item.isGroup);

  if (groupIndex === -1) {
    notifyError(MSG_GROUP_NOT_FOUND);
    return;
  }
  
  let currentItem = listData.value[groupIndex];
  if(currentItem){
    listData.value[groupIndex].group_name = editGroupName.value;
    editGroupId.value = 0;
    editGroupName.value = '';
    
    await persistListData();
  }
};


const removeGroup = async (groupId:any) => {
  
  // Find the group by the groupId
  const groupIndex = listData.value.findIndex(item => item.id === groupId && item.isGroup);

  if (groupIndex === -1) {
    notifyError(MSG_GROUP_NOT_FOUND);
    return;
  }

  // Extract the group and move all its items to the main data
  const groupToRemove = listData.value[groupIndex];
  const itemsToMove = groupToRemove.items;

  // Remove the group
  listData.value.splice(groupIndex, 1);

  // Move the items back to the main data
  listData.value = [...listData.value, ...itemsToMove];

  // Clear selection
  rowSelection.value = {};

  await persistListData();

};


const removeItemFromGroup = async (groupId:any, row:any) => {
  const groupIndex = listData.value.findIndex(item => item.id === groupId && item.isGroup);
  if (groupIndex === -1) {
    notifyError(MSG_GROUP_NOT_FOUND);
    return;
  }

  const group = listData.value[groupIndex];
  // A combined line has no id of its own; it stands for every account row it was built from.
  // A plain row still moves only its first match, as before: a group can hold the same position twice.
  const firstIndex = row?.isCombined ? -1 : group.items.findIndex((item:any) => item.id === row?.id);
  const isTarget: (item:any, index:number) => boolean = row?.isCombined
    ? (item:any) => (row.combined_keys || []).includes(accountRowKey(item))
    : (_item:any, index:number) => index === firstIndex;
  const itemsToMove = group.items.filter(isTarget);
  if (!itemsToMove.length) {
    notifyError(MSG_ITEM_NOT_FOUND_IN_GROUP);
    return;
  }
  group.items = group.items.filter((item:any, index:number) => !isTarget(item, index));

  // Create a shallow clone of the listData
  const updatedList = [...listData.value];
  updatedList.push(...itemsToMove);

  if (group.items.length === 0) {
    updatedList.splice(groupIndex, 1);
  } else {
    updatedList[groupIndex] = { ...group }; // Reassign group to trigger reactivity
  }

  // Trigger full reactivity
  listData.value = updatedList;

  await persistListData();

};


const formatGermanNumber = (num:any) => numberToGerman(num, false, 2);;

// Cache overall total once for dependent calculations
const overallTotalValue = computed(() => {
  return mainListData.value?.reduce((acc, val) => acc + Number(val.total_value || 0), 0) || 0;
});

// Denominator for what the user can actually see, so filtered percentages reach 100%.
const scopedTotalValue = computed(() => {
  return accountViewFilter(mainListData.value)?.reduce((acc, val) => acc + Number(val.total_value || 0), 0) || 0;
});

// Memoized map of groupId -> totals to avoid repeated heavy computation in templates
const groupTotalsMap = computed(() => {
  const map = {} as Record<string, any>;
  const totalAll = overallTotalValue.value;

  for (const listItem of listData.value || []) {
    if (!listItem?.isGroup || !listItem?.id || !Array.isArray(listItem.items)) continue;
    map[listItem.id] = computeGroupTotals(listItem.items, totalAll);
  }

  return map;
});

const emptyGroupTotals = () => ({
  total_entry_value: 0,
  profit_loss_price: 0,
  profit_loss_percentage: 0,
  total_value: 0,
  position_percentage: 0,
  position_target_percentage: 0,
  future_total_value: 0,
  profit_loss_target: 0,
  profit_loss_target_pa: 0,
  profit_loss_target_per_day: 0,
});

// Unfiltered on purpose: alerts must fire on the real portfolio, not on the current view.
const getGroupTotals = (groupId:any) => {
  return groupTotalsMap.value[groupId] || emptyGroupTotals();
};

// A group spanning two accounts must show only the visible half while a filter is on.
const groupScopedTotalsMap = computed(() => {
  if (accountViewIsAll()) return groupTotalsMap.value;

  const map = {} as Record<string, any>;
  const totalAll = scopedTotalValue.value;

  for (const listItem of accountScopedData.value || []) {
    if (!listItem?.isGroup || !listItem?.id || !Array.isArray(listItem.items)) continue;
    map[listItem.id] = computeGroupTotals(listItem.items, totalAll);
  }
  return map;
});

const getScopedGroupTotals = (groupId:any) => {
  return groupScopedTotalsMap.value[groupId] || emptyGroupTotals();
};

// A negative balance is a Wertpapierkredit, so it reads as credit rather than minus-cash.
const cashAmount = (row:any) => Math.abs(Number(row?.total_entry_value) || 0);

// 0 is a real result (worthless put at valuation), not "no value"; 2 decimals skips the <5 auto-bump to 0,0000.
const formatFutureTotal = (v:any) => v === 0 ? numberToGerman(0, false, 2) : v ? numberToGerman(v) : '';

const cashBaseLabel = (row:any) => (Number(row?.total_entry_value) || 0) < 0 ? t('loan_capital') : t('cash');

const cashLabel = (row:any) => {
  const base = cashBaseLabel(row);
  // Only worth naming the account when more than one is on screen.
  if (accountViewIsAll() || accountViewSelected.value.length > 1) {
    return `${base} · ${accountLabel(row?.broker, row?.account_id)}`;
  }
  return base;
};

// Cash sits at the bottom whatever the sort, or several balances alphabetise into the
// middle and split the holdings.
const orderedRows = (rows:any) => {
  if (!Array.isArray(rows)) return [];
  const holdings = rows.filter((r:any) => !isCashRow(r.original));
  const cash = rows.filter((r:any) => isCashRow(r.original));
  return cash.length ? [...holdings, ...cash] : rows;
};

// Children are drawn by visibleSubRows; keeping them out of this keyed loop avoids duplicate keys when a group holds a position twice.
const displayRows = computed(() => orderedRows(table.getRowModel().rows.filter((r:any) => r.depth === 0)));

// No key or a rejected key: peer data needs the feed, so the column shows one label instead.
const peerLocked = computed(() => apiKeyLoaded.value && (!apiKey.value || apiAuthFailed.value));

// The stored percentage is against the whole portfolio, so recompute it while filtered.
const scopedPositionPercentage = (row:any) => {
  if (accountViewIsAll()) return row?.position_percentage;
  const total = scopedTotalValue.value;
  return total > 0 ? ((Number(row?.total_value || 0) / total) * 100).toFixed(2) : 0;
};


const listTotal = ref<any>({});
// "Total" used to sit only in the broker column, so it vanished whenever broker was hidden
const footerLabelColumn = computed(() => columnOrder.value.find((id: string) => id !== 'select'));
// Ticks like the row badges, else the total outlives them at 22:00.
const peerClock = useNow({ interval: 60_000 });
const showPeerTotal = (total:any) => !peerLocked.value && !isFeedBlocked() && daysUntilMarketOpen(peerClock.value) < 0 && parseFloat(total?.peer_members) > 0;

async function calculateTotals(saveDaily = true) {
  const allRows = accountViewFilter(mainListData.value);
  if(allRows){
    // Only the unscoped total may be persisted: a single-account figure here would
    // corrupt DAILY_TOTAL and with it Home's day-change badge and the 30-day series.
    if (saveDaily && accountViewIsAll()) saveDailyTotal();

    listTotal.value = sumTotals(allRows);
  }
}

const isFilterActive = computed(() => !!globalFilter.value?.trim() || columnFilters.value.length > 0);
const filteredLeafRows = computed(() => {
  // Read first so Vue tracks them: TanStack memoizes its row models outside Vue reactivity
  newFilteredData.value;
  columnFilters.value;
  return table.getFilteredRowModel().flatRows
    .filter((row:any) => !row.original?.isGroup)
    .map((row:any) => row.original);
});
const filteredTotal = computed(() => sumTotals(filteredLeafRows.value));


// No hover override: gray-300 hover with black text broke dark mode; ghost variant already has a themed hover
// Header text: the user's own name for the column if set, else the translated default.
const columnLabels = ref<Record<string, string>>({});
const colLabel = (id:string, key = id) => columnLabelOf(columnLabels.value, id, t(key));
onMounted(async () => { columnLabels.value = await columnLabelsGet(); });
onUnmounted(columnLabelsWatch((labels) => { columnLabels.value = labels; }));

const getSortingHeader = (column:any, label:any) => sortableHeader(column, colLabel(column.id, label));
// Sorting a column with no data does nothing, so a locked column gets a lock in place of the sort button.
const lockedHeader = (label:string) => h('span', {
  class: 'inline-flex h-9 items-center gap-2 px-4 text-sm font-medium',
  title: t('peer_members_needs_subscription'),
}, [colLabel(label), h(Lock, { class: 'h-4 w-4', 'aria-hidden': 'true' })]);


const controllers: AbortController[] = [];
let chunkSize = 20;
// Positions the daily products/peers pass may still spend in the current feed window; the rest waits for the next tick.
let dailyPassBudget = Infinity;


const getProductData = async (forceUpdate = false) => {
  if(isFeedBlocked()) return;

  const controller = new AbortController();
  controllers.push(controller);

  mainListData.value = await storage.getItem('local:MAIN_LIST') || [];
  const before = mainListData.value;

  const today = todayIso();
  const shouldInclude = (item:any) => forceUpdate || item.lastUpdated !== today;
  // Deduped: the same holding in two accounts is two rows but one product to fetch.
  const stockItems = [...new Set(mainListData.value.filter(item => item.type === 'stock' && shouldInclude(item)).map(item => item.wkn).filter(Boolean))];
  const otherItems = [...new Set(mainListData.value.filter(item => item.type !== 'stock' && !isFeedExcludedType(item.type) && shouldInclude(item)).map(item => item.isin).filter(Boolean))];

  const wknChunks = chunkArray(stockItems, chunkSize);
  const isinChunks = chunkArray(otherItems, chunkSize);
  let allApiData:any[] = [];
  // Only codes the API answered get today's stamp; a failed or rate-limited chunk must retry today.
  const answered = new Set();

  try {
    
    for (const chunk of wknChunks) {
      try {
        if (chunk.length > dailyPassBudget) break;
        dailyPassBudget -= chunk.length;
        const wknParam = chunk.join(',');
        const url = `${apiBaseUrl}products?wkn=${encodeURIComponent(wknParam)}`;
        const apiData = await fetchFeed(url, controller.signal);
        if (!apiData) {
          if (apiAuthFailed.value || isApiRateLimited()) break;
          // A plain error is stamped as before, or an unknown product refetches on every refresh.
          chunk.forEach((code:any) => answered.add(code));
          continue;
        }
        chunk.forEach((code:any) => answered.add(code));
        if(apiData.status == 1 && apiData?.data?.length>0){
          allApiData = allApiData.concat(apiData.data);
        }
      } catch (chunkErr) {
        if ((chunkErr as any)?.name === 'AbortError') throw chunkErr;
        console.error('getProductData error:', chunkErr);
      }
    }

    for (const chunk of isinChunks) {
      try {
        if (chunk.length > dailyPassBudget) break;
        dailyPassBudget -= chunk.length;
        const isinParam = chunk.join(',');
        const url = `${apiBaseUrl}products?isin=${encodeURIComponent(isinParam)}`;
        const apiData = await fetchFeed(url, controller.signal);
        if (!apiData) {
          if (apiAuthFailed.value || isApiRateLimited()) break;
          // A plain error is stamped as before, or an unknown product refetches on every refresh.
          chunk.forEach((code:any) => answered.add(code));
          continue;
        }
        chunk.forEach((code:any) => answered.add(code));
        if(apiData.status == 1 && apiData?.data?.length>0){
          allApiData = allApiData.concat(apiData.data);
        }
      } catch (chunkErr) {
        if ((chunkErr as any)?.name === 'AbortError') throw chunkErr;
        console.error('getProductData error:', chunkErr);
      }
    }
    
    
    const apiMap = Object.fromEntries(
      allApiData.map(product => [product.isin, { ...product, lastUpdated: today }])
    );
    
    // Merge data into your list
    mainListData.value = mainListData.value.map(item => {
      const extraData = apiMap[item.isin];
      if (extraData && Object.keys(extraData).length > 0) {
        return { ...item, ...extraData };
      } else if(answered.has(item.wkn) || answered.has(item.isin)) {
        // If the item was supposed to be updated but no data found, set lastUpdated to today to avoid refetching
        return { ...item, lastUpdated: today };
      }else {
        return item;
      }
    });
    // Merge, not overwrite: a price pass may have written MAIN_LIST during this network wait.
    await mainListWriteChanges(before, mainListData.value);

  } catch (err) {
    console.error('getProductData Failed to fetch product data:', err);
  } finally {
    const idx = controllers.indexOf(controller);
    if (idx !== -1) controllers.splice(idx, 1);
  }
};

const isPriceLoading = ref(false);
// Of the last pass, prices or underlyings: only new quotes may stamp PRICES_UPDATED_AT, which triggers the alert check.
let quotesArrived = false;
const reloadPriceData = async(forceUpdate=false) =>{
  // forceUpdate means the Reload button, so only then say why nothing happened; the interval stays silent.
  if(isRefreshing.value || isPriceLoading.value){
    if(forceUpdate) toast({ title: t('refresh_already_running') });
    return;
  }
  if(isApiRateLimited() || isFeedBlocked()){
    if(forceUpdate) toast(await reloadBlockedNotice(t, locale.value));
    return;
  }
  const currentData = mainListData.value;

  // Set before the first await, or a double click starts two charged passes.
  isPriceLoading.value = true;
  try {
    const notice = forceUpdate ? await reloadBlockedNotice(t, locale.value) : null;
    if(notice){
      toast(notice);
      return;
    }
    // Reload forces prices only: products and peers stay once a day.
    // Checked between stages: each starts new metered requests, and the page may be gone.
    quotesArrived = await getPriceData(forceUpdate);
    if (isLeaving) return;
    // The limit and key banners already explain their failures.
    if(forceUpdate && !quotesArrived && !isApiRateLimited() && !apiAuthFailed.value){
      toast({ title: t('reload_failed'), description: t('reload_failed_hint'), variant: 'destructive' });
    }
    if (await getUnderlyingPriceData(forceUpdate)) quotesArrived = true;
    if (isLeaving) return;
    await getCurrencyRate(forceUpdate);
    if (isLeaving) return;

    const priceFields = [
      'bid','ask',
      'sideways_return_pa',
      'yield_pa_since_purchase',
      'profit_loss_price','profit_loss_percentage',
      'profit_loss_target_per_day','total_value',
      'profit_loss_target','profit_loss_target_pa',
      'underlying_price',
    ];

    mainListData.value = await storage.getItem('local:MAIN_LIST') || [];

    // Per position, not per wkn: one wkn in two accounts flashed only the first row.
    const oldByPosition = new Map(currentData.map(i => [accountPositionKey(i), i]));
    mainListData.value.forEach(item => {
      const oldItem = oldByPosition.get(accountPositionKey(item));
      if (!oldItem) return;
      priceFields.forEach(key => {
        const oldValue = oldItem[key] ?? 0;
        const newValue = item[key] ?? oldValue;
        if (newValue !== oldValue) {
          // Second key is the combined row's: price is per product, so a child's move is its move.
          const combinedKey = accountPositionKey({ ...(item as any), account_id: '', deposite_number: '' });
          document.querySelectorAll(`[data-position="${accountPositionKey(item)}"][data-field="${key}"], [data-position="${combinedKey}"][data-field="${key}"]`)
            .forEach((rowEl:any) => {
              rowEl.classList.remove('up', 'down');
              void rowEl.offsetWidth; // ✅ Force reflow to restart animation
              rowEl.classList.add(newValue > oldValue ? 'up' : 'down');
              setTimeout(() => rowEl.classList.remove('up', 'down'), 2000);
            });
        }
      });
    });

    await getLatestMainListData(true);
  } catch (e) {
    console.error('reloadPriceData failed:', e);
  } finally {
    isPriceLoading.value = false;
  }
}

const getPeerProductData = async () => {
  if(isFeedBlocked()) return;
  const controller = new AbortController();
  controllers.push(controller);

  mainListData.value = await storage.getItem('local:MAIN_LIST') || [];
  const before = mainListData.value;
  const today = todayIso();
  // Deduped: the same holding in two accounts is two rows but one peers request.
  const wknList = [...new Set(mainListData.value
    .filter(item => item.peerslastUpdated !== today && !isFeedExcludedType(item.type))
    .map(item => item.wkn)
    .filter(Boolean))];
  // Only stamp wkns the API actually answered: a failed or skipped fetch must retry today.
  const answered = new Set();


  const allApiData: Record<string, any> = {};

  const fetchPeers = async (wkn:any) => {
    try {
      const url = `${apiBaseUrl}peers?wkn=${encodeURIComponent(wkn)}`;
      const apiData = await fetchFeed(url, controller.signal);
      if (!apiData) {
        // A plain error is stamped as before; only auth and rate-limit misses retry today.
        if (!apiAuthFailed.value && !isApiRateLimited()) answered.add(wkn);
        return;
      }
      answered.add(wkn);
      if (apiData.status === 1 && apiData?.data?.length>0) {
        allApiData[wkn] = {
          wkn: wkn,
          peer_members: apiData.data,
          peerslastUpdated: today
        };
      }
    } catch (chunkErr) {
      if ((chunkErr as any)?.name === 'AbortError') throw chunkErr;
      console.error('getPeerProductData error:', wkn, chunkErr);
    }
  };

  try {
    // One request per wkn, so run a few at a time instead of strictly one after another.
    for (const batch of chunkArray(wknList, 4)) {
      if (apiAuthFailed.value || isApiRateLimited() || batch.length > dailyPassBudget) break;
      dailyPassBudget -= batch.length;
      await Promise.all(batch.map(fetchPeers));
    }
    
    // Merge data into your list
    mainListData.value = mainListData.value.map(item => {
      const extraData = allApiData[item.wkn];

        if (extraData && Object.keys(extraData).length > 0) {
          return { ...item, ...extraData };
        } else if(answered.has(item.wkn)){
          return { ...item, peerslastUpdated: today };
        }else {
          return item;
        }

    });

    // Merge, not overwrite: a price pass may have written MAIN_LIST during this network wait.
    await mainListWriteChanges(before, mainListData.value);

  } catch (err) {
    console.error('getPeerProductData Failed to fetch product data:', err);
  } finally {
    const idx = controllers.indexOf(controller);
    if (idx !== -1) controllers.splice(idx, 1);
  }
};

const getNestedValue = (obj:any, path:any) => {
  if (!path || typeof path !== 'string') return undefined; // Ensure path is valid
  if (!path.includes('.')) return obj[path]; // Return flat property
  return path.split('.').reduce((acc, part) => acc && acc[part], obj);
};


const amountFields = [
  'buy_price',
  'total_entry_value',
  'profit_loss_price',
  'profit_loss_percentage',
  'profit_loss_target_per_day',
  'bid',
  'ask',
  'total_value',
  'future_total_value',
  'underlying_price',
  'cap_strike',
  'cap_disco_os',
  'profit_loss_target',
  'profit_loss_target_pa',
  'distance_to_the_cap',
  'position_percentage',
  'position_target_percentage',
  'currency_rate',
  'sideways_return_pa',
  'yield_pa_since_purchase',
  'market_cap',
  ];

const exportDelimiter = ref(';');
// Selected rows if the user ticked any, otherwise everything in the table.
const rowsToExport = () => {
  if (!Object.keys(rowSelection.value).length) return combinedData.value;
  return combinedData.value.filter(item => rowSelection.value[tableRowKey(item)] === true);
};

// Cell value as it should appear in a file: peers joined, amounts rounded to 2 decimals.
const exportCellValue = (row:any, col:any) => {
  const value = getNestedValue(row, col.accessorKey || col.id);
  if (col.accessorKey === 'peer_members') return value != null ? value.join(',') : '';
  if (col.accessorKey === 'quanto2') return value ? t(value) : '';
  if (col.accessorKey === 'currency_rate') return Number.isFinite(parseFloat(value)) ? Number(parseFloat(value).toFixed(4)) : '';
  // Unrounded: ratios like 0,001 exported as 0 at 2 decimals.
  if (col.accessorKey === 'ratio') return Number.isFinite(parseFloat(value)) ? parseFloat(value) : '';
  if (amountFields.includes(col.accessorKey)) return value != null ? Number(parseFloat(value).toFixed(2)) : '';
  return value;
};

const exportCSV = () => {
  const delimiter = exportDelimiter.value;
  const activeColumns = columns.value.filter(col => !['select','id','profile_photo','actions'].includes(col.id));

  // A custom name may hold the delimiter or a quote; unquoted it would shift every column after it.
  const csvCell = (name:string) => (name.includes(delimiter) || name.includes('"') ? `"${name.replace(/"/g, '""')}"` : name);
  const header = columnExportNames(activeColumns.map(col => col.id), columnLabels.value).map(csvCell).join(delimiter) + '\n';
  const body = rowsToExport()
    .map(row => activeColumns.map(col => exportCellValue(row, col) ?? '').join(delimiter))
    .join('\n');

  downloadCsv(header + body, `list_${fileTimestamp()}.csv`);
}

const exportXlsx = async () => {
  const activeColumns = columns.value.filter(col => !['select', 'id', 'actions'].includes(col.id));

  const names = columnExportNames(activeColumns.map(col => col.id), columnLabels.value);
  const exportData = rowsToExport().map(row => {
    const newRow:any = {};
    activeColumns.forEach((col, i) => {
      newRow[names[i]] = exportCellValue(row, col);
    });
    return newRow;
  });

  // SheetJS loads on demand; a failed chunk load must not end as a click that does nothing.
  try {
    await downloadXlsx(exportData, 'Sheet1', `list_${fileTimestamp()}.xlsx`);
  } catch (err) {
    console.error('exportXlsx error:', err);
    notifyError('forecast_export_failed');
  }
};

const wknLink = ref('');
const isinLink = ref('');
const priceUpdateDuration = ref(30);

const loadingRows = ref(14);
const isLoading = ref(true);

const restoreSortState = () => {
  const savedSortState = safeJsonGet<any[]>("tableSortState", []);
  sorting.value = savedSortState;
};


const cancellAllRequests = () => {
  controllers.forEach(c => c.abort())
  controllers.length = 0
};

let priceInterval: ReturnType<typeof setInterval> | null = null;

// onMounted awaits storage before it starts the intervals; leaving during that wait must not start them afterwards.
let isLeaving = false;

onBeforeUnmount(() => {
  isLeaving = true;
  cancellAllRequests();
  abortPriceRequests();
  stickyObserver?.disconnect();
});

onBeforeRouteLeave(() => {
  isLeaving = true;
  cancellAllRequests();
  abortPriceRequests();
});

onUnmounted(() => {
  if (priceInterval !== null) clearInterval(priceInterval);
  priceInterval = null;
});

// Watched, not read once: the background also refreshes prices while this page is open.
const listUpdatedAt = ref<any>('');
const unwatchListUpdatedAt = storage.watch<any>('local:list_updated_at', (value) => {
  listUpdatedAt.value = value ?? '';
});
onUnmounted(unwatchListUpdatedAt);

const startPriceWatch = onPricesDue(() => reloadPriceData());

onMounted( async() => {
  nextTick(observeStickyHeaders);
  await getApiKey();
  await getLatestData();
  listUpdatedAt.value = await storage.getItem('local:list_updated_at') ?? '';
  await paintFromStorage();

  restoreSortState();
  await loadAlerts();
  isFirstLoad = true;

  // Not awaited: alerts, settings and intervals must not wait on the network pass.
  // A Reload click during the load above already runs the same passes.
  if(apiKey.value && !isPriceLoading.value) refreshFromNetwork();
  startPriceWatch();

  setTimeout(()=>{
  },1000);

  const settings = await storage.getItem('local:settings') as Record<string, any> | null;
  if(settings){
    wknLink.value          = settings.wkn_link            ?? '';
    isinLink.value         = settings.isin_link           ?? '';
    exportDelimiter.value  = settings.export_delimiter    ?? ';';
    priceUpdateDuration.value = Number(settings.price_duration) > 0 ? Number(settings.price_duration) : 30;
  }

  if (isLeaving) return;
  // Outside the settings block: a fresh install has no saved settings and never auto-refreshed.
  if(apiKey.value && priceUpdateDuration.value > 0){
    priceInterval = setInterval(async()=>{
      await reloadPriceData();
    }, priceUpdateDuration.value * 60 * 1000);
  }
});


// A count, not a flag: an account switch can start a second pass before the first ends.
const activeRefreshes = ref(0);
const isRefreshing = computed(() => activeRefreshes.value > 0);
// Network passes read-modify-write MAIN_LIST, so a note typed mid-pass would be overwritten.
const isSyncing = computed(() => isRefreshing.value || isPriceLoading.value);

const getLatestMainListData = async(isPriceReload=false) =>{
  await paintFromStorage();
  if(apiKey.value){
    await refreshFromNetwork(isPriceReload);
  }

  //new added for page change issue
}

// Paint from storage first; the network pass can take many seconds on the first load of a day.
const paintFromStorage = async() =>{
  await calculateLatestMainListData();
  mainListData.value = await storage.getItem('local:MAIN_LIST') || [];
  // No DAILY_TOTAL save yet when a network pass follows: cached prices would stand in for today on Home.
  calculateTotals(!apiKey.value);
  await getLatestListData();
  isLoading.value = false;
}

const refreshFromNetwork = async(isPriceReload=false) =>{
  // The banner already explains the wait; cached rows stay until the window reopens.
  if (isApiRateLimited()) {
    // The paint skipped DAILY_TOTAL expecting this pass; save from cached prices as the old failed-fetch path did.
    calculateTotals();
    return;
  }
  activeRefreshes.value++;
  try {
    // Prices first: on the first open of a day the products/peers pass alone nearly fills a feed window.
    if(!isPriceReload){
      // Checked between stages: each starts new metered requests, and the page may be gone.
      quotesArrived = await getPriceData();
      if (isLeaving) return;
      if (await getUnderlyingPriceData()) quotesArrived = true;
      if (isLeaving) return;
      await getCurrencyRate();
      if (isLeaving) return;
    }

    const today = todayIso();
    const rows:any[] = await storage.getItem('local:MAIN_LIST') || [];
    // Same filters as getProductData/getPeerProductData, or a row they never stamp keeps this true all day.
    const dailyPending = rows.some(r => !isFeedExcludedType(r.type) && (
      ((r.type === 'stock' ? r.wkn : r.isin) && r.lastUpdated !== today) || (r.wkn && r.peerslastUpdated !== today)));
    if(dailyPending && !isFeedBlocked()){
      // /usage is never metered; no answer means no budget, as before.
      const feedWindow:any = (await fetchApiUsage(apiKey.value) as any)?.window;
      if (isLeaving) return;
      dailyPassBudget = Number(feedWindow?.limit) > 0 ? Math.max(0, feedWindow.limit - (Number(feedWindow.used) || 0)) : Infinity;
      await getProductData();
      if (isLeaving) return;
      await getPeerProductData();
      if (isLeaving) return;
      // Only rows that just got their underlying_isin are stale here, so this costs a few positions at most.
      if (await getUnderlyingPriceData()) quotesArrived = true;
      if (isLeaving) return;
    }
    // First pass ran before cap/strike/underlying arrived; without this, new positions show a wrong Zielwert until the next price interval.
    await calculateLatestMainListData(quotesArrived);
    if (isLeaving) return;
    // After the recalculation: the switch compares against the fresh own bid.
    await getPeerSwitchData();
    if (isLeaving) return;
    mainListData.value = await storage.getItem('local:MAIN_LIST') || [];

    calculateTotals();
    await getLatestListData();
  } catch (err) {
    // Cached rows are already on screen; the next interval or Reload retries.
    console.error('refreshFromNetwork error:', err);
  } finally {
    activeRefreshes.value--;
  }
}


//listData
const getLatestListData = async() =>{
  const currentListData = await storage.getItem<any>('local:LIST_DATA');
  if(currentListData){
    listData.value = currentListData;
  }

  const newStockData =  mainListData.value;
  const currentData = listData.value || [];

  if(currentData.length===0){
    currentData.push(...newStockData.map(stock => ({...stock, isGroup: false})));
  }else{
    // Shared with MAIN_LIST so the two stores can never disagree about identity.
    const getKey = (item:any) => accountPositionKey(item);
    const newWknSet = new Set(newStockData.map(stock => getKey(stock)));

    // Indexed once up front; findIndex per stock was O(n²) with a key rebuild on every compare. First match wins, as before.
    const groupIndex = new Map();
    const topIndex = new Map();
    currentData.forEach((entry, i) => {
      if (entry.isGroup && Array.isArray(entry.items)) {
        // Heals lists saved with a position twice in one group; the copy was never updated anyway.
        const seen = new Set();
        entry.items = entry.items.filter((item:any) => !seen.has(getKey(item)) && seen.add(getKey(item)));
        entry.items.forEach((item:any, j:any) => {
          const key = getKey(item);
          if (!groupIndex.has(key)) groupIndex.set(key, { group: entry, itemIndex: j });
        });
      } else if (!entry.isGroup) {
        const key = getKey(entry);
        if (!topIndex.has(key)) topIndex.set(key, i);
      }
    });

    newStockData.forEach((newStock) => {
      const key = getKey(newStock);

      // 1. Try updating inside a group
      const inGroup = groupIndex.get(key);
      if (inGroup) {
        const { group, itemIndex } = inGroup;
        group.items[itemIndex] = { ...group.items[itemIndex],...newStock,isGroup: false };
        return;
      }

      // 2. Try updating top-level item
      const top = topIndex.get(key);
      if (top !== undefined) {
        currentData[top] = { ...currentData[top], ...newStock, isGroup: false };
        return;
      }

      // 3. Add new item if not found at all
      currentData.push({...newStock, isGroup: false,});
      topIndex.set(key, currentData.length - 1);
    });

    // Step 2: Remove items not present in newStockData
    for (let i = currentData.length - 1; i >= 0; i--) {
      const entry = currentData[i];

      if (entry.isGroup && Array.isArray(entry.items)) {
        entry.items = entry.items.filter((item:any) => newWknSet.has(getKey(item)));
        // Optionally remove empty groups
        if (entry.items.length === 0) {
          currentData.splice(i, 1);
        }
      } else if (!entry.isGroup && !newWknSet.has(getKey(entry))) {
        currentData.splice(i, 1);
      }
    }
  }
  
  //set init
  const clonedData = deepCloneReactiveData(currentData);
  listData.value = clonedData;
  await storage.setItem('local:LIST_DATA',clonedData);
}

const formattedWKNLink = (wkn:any) =>{
  return wknLink.value.replace('$WKN', wkn);
}

const formattedISINLink = (isin:any) =>{
  return isinLink.value.replace('$ISIN', isin);
}


const hlFields = [
  'yield_pa_since_purchase', 'profit_loss_price', 'profit_loss_percentage',
  'total_value', 'future_total_value', 'sideways_return_pa',
];

// From displayed rows, not MAIN_LIST: an account filter or combined view otherwise marks a row that isn't on screen.
const hlExtremes = computed(() => {
  const leaves = combinedData.value.flatMap((entry:any) => entry.isGroup ? (entry.items || []) : [entry]);
  const map:any = {};
  for (const field of hlFields) {
    let high = -Infinity;
    let low = Infinity;
    for (const item of leaves) {
      const value = item?.[field];
      if (typeof value !== 'number' || isNaN(value) || value === 0) continue;
      if (value > high) high = value;
      if (value < low) low = value;
    }
    map[field] = high === -Infinity ? null : { high, low };
  }
  return map;
});

function getClassForHL(field:any, currentValue:any) {
  const extremes = hlExtremes.value[field];
  if (!extremes) return '';

  const highValue = extremes.high;
  const lowValue = extremes.low;
  
  if (currentValue === highValue) {
    return 'high';
  }

  if (currentValue === lowValue) {
    return 'low';
  }

  return '';
}

// undefined, not '', so Vue drops the title attribute on unmarked cells.
function getTitleForHL(field:any, currentValue:any) {
  const hl = getClassForHL(field, currentValue);
  return hl ? t(hl === 'high' ? 'column_highest' : 'column_lowest') : undefined;
}

// alert.type is the alert scope (stock/group/total); the instrument type lives on the position row.
const alertRowType = (alert:any) => alert.type !== 'stock' ? undefined
  : alert.combined ? alertCombinedRow(alert, mainListData.value)?.type
  : mainListData.value.find((i:any) => i.wkn === alert.type_id && i.stock_name === alert.stock_name && alertMatchesRow(alert, i))?.type;

// Called per cell, so bucket once instead of scanning every alert per cell.
const alertsByKey = computed(() => {
  const map = new Map();
  for (const a of alerts.value as any[]) {
    const key = `${a.field}|${a.type_id}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(a);
  }
  return map;
});

function getClassForAlert(field:any, row:any) {
  const matchingAlerts = (alertsByKey.value.get(`${field}|${row?.wkn}`) || []).filter(
    (a:any) => alertMatchesRow(a, row)
  );
  
  if (matchingAlerts.length === 0) return '';

  const topConditions = ['>=', '>'];
  const bottomConditions = ['<=', '<'];

  let topColor = '';
  let bottomColor = '';

  for (const alert of matchingAlerts) {
    const isActive = alert.status !== 1;
    if (topConditions.includes(alert.condition)) {
      if(isActive) topColor = 'border-top-green';
      else topColor = 'border-top-red';
    }

    if (bottomConditions.includes(alert.condition)) {
      if (isActive) bottomColor = 'border-bottom-green';
      else bottomColor = 'border-bottom-red';
    }
  }

  const classes:any[] = [];
  if (topColor) classes.push('alert_top', topColor);
  if (bottomColor) classes.push('alert_bottom', bottomColor);
  if (matchingAlerts.length > 1) classes.push('alert_bg','bg-success/20');

  return classes.join(' ');
}


/* Alert */
const alertForm = reactive<any>({
  alert_name:'',
  type:'',
  type_id:'',
  field:'',
  condition:'==',
  alert_value:0,
  stock_name:'',
  status:0,
});


// stored values stay symbols (evaluateAlerts matches on them); only the label is spelled out
const conditionLabel = (value: string) => CONDITION_KEYS[value] ? t(CONDITION_KEYS[value]) : value;
const conditionOptions = computed(() => Object.keys(CONDITION_KEYS)
  .map((value) => ({ value, label: conditionLabel(value) })));

const isAlertModal = ref(false);
const selectedItem = ref<any>(null);
const isOpenAlertList = ref(false);
const alertType = ref('stock'); // stock, total, group
const fieldOptions = ref<any[]>([]);

function setAlertFields(){
  if(alertType.value=='stock'){
    fieldOptions.value = [
      { value: 'bid', label: colLabel('bid', 'bid_price') },
      { value: 'profit_loss_price', label: colLabel('profit_loss_price') },
      { value: 'profit_loss_percentage', label: colLabel('profit_loss_percentage') },
      { value: 'sideways_return_pa', label: colLabel('sideways_return_pa') },
      { value: 'underlying_price', label: colLabel('underlying_price') },
      { value: 'yield_pa_since_purchase', label: colLabel('yield_pa_since_purchase') },
      { value: 'dc_dist_cap', label: colLabel('dc_dist_cap') },
      { value: 'dc_dist_barrier', label: colLabel('dc_dist_barrier') },
    ];
    // Blanked on a combined row (it is per purchase), so an alert on it could never fire.
    if (selectedItem.value?.isCombined || selectedEditItem.value?.combined) {
      fieldOptions.value = fieldOptions.value.filter((o:any) => o.value !== 'yield_pa_since_purchase');
    }
  }else if(alertType.value=='total'){
    fieldOptions.value = [
      { value: 'total_entry_value', label: colLabel('total_entry_value') },
      { value: 'profit_loss_price', label: colLabel('profit_loss_price') },
      { value: 'total_value', label: colLabel('total_value') },
      { value: 'future_total_value', label: colLabel('future_total_value') },
      { value: 'profit_loss_percentage', label: colLabel('profit_loss_percentage') },
    ];
  }else if(alertType.value=='group'){
    fieldOptions.value = [
      { value: 'total_entry_value', label: colLabel('total_entry_value') },
      { value: 'profit_loss_percentage', label: colLabel('profit_loss_percentage') },
      { value: 'profit_loss_price', label: colLabel('profit_loss_price') },
      { value: 'total_value', label: colLabel('total_value') },
      { value: 'position_percentage', label: colLabel('position_percentage') },
    ];
  }

}

function openModal(item:any, type='stock') {
  selectedItem.value = item;
  if(selectedItem.value?.wkn){
    resetAlertForm();
    isAlertModal.value = true;
    alertType.value = type;
    setAlertFields();
    if(type=='group'){
      selectedItem.value = getGroupTotals(item.id);
      selectedItem.value.wkn = item.id;
      selectedItem.value.stock_name = item.group_name;
    }
  }
}

function closeModal() {
  isAlertModal.value = false;
  resetAlertForm();
  clearRowSelecttion();
}

// Also run on open: closing via X or overlay skips closeModal, so an old edit would leak into the next create.
function resetAlertForm() {
  selectedEditItem.value = null;
  alertForm.alert_name = '';
  alertForm.type = '';
  alertForm.type_id = '';
  alertForm.field = '';
  alertForm.condition = '==';
  alertForm.alert_value = 0;
  alertForm.stock_name = '';
  alertForm.status = 0;
}

const clearRowSelecttion = ()=>{
  // Clear row selection
  rowSelection.value = {}
  groupName.value = '';
  selectedGroup.value = '';
}

const onAlertFieldChange = (event:any) =>{
  const raw = selectedItem.value?.[alertForm.field];
  const parsed = raw == null ? NaN : Number(raw);
  if (Number.isFinite(parsed)) {
    alertForm.alert_value = parsed.toFixed(2);
  }
}

const alerts = ref<any[]>([]);
// Fresh read, not the page copy: the background completes alerts while this page is open, and a stale write re-armed them.
async function mutateAlerts(change: (list: any[]) => any[]) {
  const fresh = await storage.getItem<any[]>('local:ALERTS') || [];
  alerts.value = change(Array.isArray(fresh) ? fresh : []);
  await storage.setItem('local:ALERTS', JSON.parse(JSON.stringify(alerts.value)))
}

// Load alerts from local storage
async function loadAlerts() {
  const saved = await storage.getItem<any>('local:ALERTS')
  if (saved) {
    alerts.value = saved
  }
}

// The background marks alerts completed; without this the list and cell highlights stayed pending until a reload.
const unwatchAlerts = storage.watch<any[]>('local:ALERTS', (saved) => {
  alerts.value = Array.isArray(saved) ? saved : [];
});
onUnmounted(unwatchAlerts);

// --- MAIN functions ---
// Create new alert
async function createAlert() {
  void alertRequestNotifications();
  const exists = alerts.value.some(
    (a) => a.field === alertForm.field
    && a.type_id === alertForm.type_id
    && a.condition === alertForm.condition
    && a.alert_value === alertForm.alert_value
    && a.status === alertForm.status
    && alertSameAccounts(a, selectedItem.value)
  )

  if (exists) {
    // 🚨 Show warning
    toast({ title: t('alert_with_same_settings_already_exists'), variant: 'destructive' });
    return
  }

  const newAlert = {
    id: crypto.randomUUID(),
    alert_name: alertForm.alert_name,
    type: alertType.value,
    field: alertForm.field,
    condition: alertForm.condition,
    alert_value: alertForm.alert_value,
    type_id: selectedItem.value.wkn,
    stock_name: selectedItem.value.stock_name,
    // Undefined on total and group alerts, which have no account to belong to.
    broker: selectedItem.value.broker,
    account_id: selectedItem.value.account_id,
    status:0, //0:pending, 1:complete
  }
  // Fixed account set: an account that buys this product later does not silently change the figure.
  if (alertType.value === 'stock' && selectedItem.value.isCombined) {
    Object.assign(newAlert, { combined: true, combined_accounts: [...(selectedItem.value.combined_accounts || [])] });
  }

  // The background checks a newly pending alert at once, so one already met fires without waiting for prices.
  await mutateAlerts((list) => [...list, newAlert]);
  toast({ title: t('alert_created_successfully') });

  closeModal();
}

// Update an existing alert
const selectedEditItem = ref<any>(null);
async function openEditAlert(id:any) {
  isOpenAlertList.value = false;
  const idx = alerts.value.findIndex((a) => a.id === id)
  if (idx !== -1) {
    const currentAlert = alerts.value[idx];
    
    alertType.value = currentAlert.type;

    if(alertType.value==='stock' && currentAlert.combined){
      // Not on screen while split, so rebuild it from MAIN_LIST for the current-value prefill.
      selectedItem.value = alertCombinedRow(currentAlert, mainListData.value);
    }else if(alertType.value==='stock'){
      selectedItem.value = listData.value.find(item => item.wkn === currentAlert.type_id && alertMatchesRow(currentAlert, item));
    }else if(alertType.value==='total'){
      selectedItem.value = listTotal.value;
    }

    selectedEditItem.value = currentAlert;
    // After both are set: the field list depends on whether this is a combined alert.
    setAlertFields();
    
    alertForm.id = selectedEditItem.value.id;
    alertForm.alert_name = selectedEditItem.value.alert_name;
    alertForm.type = selectedEditItem.value.type;
    alertForm.type_id = selectedEditItem.value.type_id;
    alertForm.stock_name = selectedEditItem.value.stock_name;

    alertForm.field = selectedEditItem.value.field;
    alertForm.condition = selectedEditItem.value.condition;
    alertForm.alert_value = selectedEditItem.value.alert_value;
    alertForm.status = 0;
    isAlertModal.value = true;
  }
}

// Update an existing alert
async function updateAlert(id:any) {
  void alertRequestNotifications();
  const updatedData = { ...alertForm };
  let found = false;
  await mutateAlerts((list) => list.map((a) => {
    if (a.id !== id) return a;
    found = true;
    return { ...a, ...updatedData };
  }));
  if (found) toast({ title: t('alert_updated_successfully') });
  closeModal();
}

// Delete an alert
function confirmDeleteAlert(id: string) {
  askConfirm(t('confirm_delete_alert'), () => deleteAlert(id));
}

async function deleteAlert(id: string) {
  await mutateAlerts((list) => list.filter((a) => a.id !== id));
  toast({ title: t('alert_deleted_successfully') });
}




// Keyed by position, not wkn: the same product in two accounts is two rows, and the
// first match would take the other account's edit.
const updatePositionTarget = async (row:any,target:any,groupId=null) => {
  const key = accountPositionKey(row);

  //main
  let index = mainListData.value.findIndex(item => accountPositionKey(item) === key);
  if (index !== -1) {
    mainListData.value[index].position_target_percentage = target;
    await mainListSetField(key, 'position_target_percentage', target);
  }

  //list
  index = listData.value.findIndex(item => accountPositionKey(item) === key);
  if (index !== -1) {
    listData.value[index].position_target_percentage = target;
    await persistListData();
  }

  if (groupId) {
    const groupIndex = listData.value.findIndex(item => item.id === groupId && item.isGroup);
    if (groupIndex !== -1) {
      const subItemIndex = listData.value[groupIndex].items.findIndex((item:any) => accountPositionKey(item) === key);
      if (subItemIndex !== -1) {
        listData.value[groupIndex].items[subItemIndex].position_target_percentage = target;
        await persistListData();
      }
    }
  }

}

const debounceUpdatePositionTarget = debounce((row, target, groupId = null) => {
  updatePositionTarget(row, target, groupId)
}, 500);


const updateNotes = async (row:any,target:any,groupId=null) => {
  const key = accountPositionKey(row);

  //main
  let index = mainListData.value.findIndex(item => accountPositionKey(item) === key);
  if (index !== -1) {
    mainListData.value[index].notes = target;
    await mainListSetField(key, 'notes', target);
  }

  //list
  index = listData.value.findIndex(item => accountPositionKey(item) === key);
  if (index !== -1) {
    listData.value[index].notes = target;
    await persistListData();
  }

  if (groupId) {
    const groupIndex = listData.value.findIndex(item => item.id === groupId && item.isGroup);
    if (groupIndex !== -1) {
      const subItemIndex = listData.value[groupIndex].items.findIndex((item:any) => accountPositionKey(item) === key);
      if (subItemIndex !== -1) {
        listData.value[groupIndex].items[subItemIndex].notes = target;
        await persistListData();
      }
    }
  }

}
const debounceUpdateNotes = debounce((row, target, groupId = null) => {
  updateNotes(row, target, groupId)
}, 500);

</script>

<style scoped>
/* Table*/
th {
  text-align: right;
  padding: 8px 4px;
  font-weight: bold;
  border-bottom: 2px solid hsl(var(--border));
  white-space: nowrap;
}

/* padding: 8px 4px; */

/* Table cells */
th,td {
  text-align: right;
  padding: 6px 8px!important;
  border-bottom: 1px solid hsl(var(--border));
  white-space: nowrap;
}

.col-text { text-align: left; }

/* backgrounds sit on the cells, not the rows, so sticky cells stay opaque and match their row */
#table_list {
  --tbl-head: hsl(var(--muted));
  --tbl-row: hsl(var(--card));
  --tbl-row-alt: color-mix(in srgb, hsl(var(--muted)) 70%, hsl(var(--card)));
  --tbl-row-hover: color-mix(in srgb, hsl(var(--muted)) 90%, hsl(var(--foreground)));
  /* chart-1 blue, not primary: primary is near-black, so its tint read as one more grey stripe */
  --tbl-row-selected: color-mix(in srgb, var(--chart-1) 16%, hsl(var(--card)));
  font-variant-numeric: tabular-nums;
}
#table_list tbody tr > td { background-color: var(--tbl-row); }
#table_list tbody tr:nth-child(even) > td { background-color: var(--tbl-row-alt); }
#table_list tbody tr:hover > td { background-color: var(--tbl-row-hover); }
#table_list tbody tr.row-selected > td { background-color: var(--tbl-row-selected); }

/* inset shadow, not border-bottom: collapsed borders scroll away from a sticky header */
#table_list thead th {
  background-color: var(--tbl-head);
  color: hsl(var(--foreground) / 0.75);
  font-weight: 600;
  border-bottom: none;
  box-shadow: inset 0 -1px 0 hsl(var(--foreground) / 0.15);
}
/* the head background above out-ranks the layered bg-accent utility that marks the sorted column */
#table_list thead th.bg-accent {
  background-color: hsl(var(--accent));
  color: hsl(var(--accent-foreground));
}
/* idle sort arrows on every column drowned out the one column actually sorted */
#table_list thead :deep(.lucide-arrow-up-down-icon) { opacity: 0.3; transition: opacity 0.15s; }
#table_list thead th:hover :deep(.lucide-arrow-up-down-icon) { opacity: 0.9; }

.high{
  display: block;
  padding: 6px;
  border-left: 2px solid hsl(var(--success));
  border-right: 2px solid hsl(var(--success));
}

.low{
  display: block;
  padding: 6px;
  border-left: 2px solid hsl(var(--destructive));
  border-right: 2px solid hsl(var(--destructive));
}

td:has(.high),
td:has(.low) {
  padding: 1px!important;
}

td:has(.alert_top),
td:has(.alert_bottom) {
  padding: 1px!important;
}

.alert_bg {
  display: block;
  padding: 6px;
}

.alert_top {
  display: block;
  padding: 6px;
  border-top-width: 2px;
  border-top-style: solid;
}

.alert_bottom {
  display: block;
  padding: 6px;
  border-bottom-width: 2px;
  border-bottom-style: solid;
}

.border-top-red {
  border-top-color: hsl(var(--destructive)) !important;
}
.border-top-green {
  border-top-color: hsl(var(--success)) !important;
}
.border-bottom-red {
  border-bottom-color: hsl(var(--destructive)) !important;
}

.border-bottom-green {
  border-bottom-color: hsl(var(--success)) !important;
}


.price_cell {
  transition: color 0.5s ease, background-color 0.5s ease;
}

/* tints, not solid fills, so dark cell text stays readable during the flash */
.up {  background-color: hsl(var(--success) / 0.25); }
.down {  background-color: hsl(var(--destructive) / 0.25); }

/* the main table's right-aligned th,td rule above also reaches this dialog's text columns */
.alerts-table th,
.alerts-table td { text-align: left; }

.sticky_column {
  position: sticky;
  top: 0px;
}

.sticky_column_last {
  box-shadow: inset -1px 0 0 hsl(var(--foreground) / 0.15);
}
.scrolled-x .sticky_column_last {
  box-shadow: inset -1px 0 0 hsl(var(--foreground) / 0.15), 6px 0 8px -4px rgb(0 0 0 / 0.12);
}
#table_list thead th.sticky_column_last {
  box-shadow: inset 0 -1px 0 hsl(var(--foreground) / 0.15), inset -1px 0 0 hsl(var(--foreground) / 0.15);
}
.scrolled-x #table_list thead th.sticky_column_last {
  box-shadow: inset 0 -1px 0 hsl(var(--foreground) / 0.15), inset -1px 0 0 hsl(var(--foreground) / 0.15), 6px 0 8px -4px rgb(0 0 0 / 0.12);
}

/* solid navy band + closing rule: a pale tint reads as another zebra stripe; hue of --chart-1 */
:global(:root) {
  --grp-bg: #1e3a5f; --grp-bg-hover: #172e4b; --grp-fg: #ffffff; --grp-danger: #fecaca;
  --grp-child-bg: #e3ebf5; --grp-child-bg-hover: #d0deee; --grp-child-fg: #0f1f33; --grp-child-bar: #1e3a5f; --grp-child-line: #c9d7e8;
}
/* vars, not :global(.dark) rules: the scoped [data-v] attribute out-ranked those and dark mode kept the light tints */
:global(.dark) {
  --grp-bg: #2c4a70; --grp-bg-hover: #253f60; --grp-fg: #ffffff; --grp-danger: #fca5a5;
  --grp-child-bg: #14223a; --grp-child-bg-hover: #1b2c48; --grp-child-fg: #dbe6f3; --grp-child-bar: #7096c8; --grp-child-line: #233652;
}
.group-row,
.group-row > td { background-color: var(--grp-bg) !important; color: var(--grp-fg); font-weight: 700; }
.group-row:hover,
.group-row:hover > td { background-color: var(--grp-bg-hover) !important; }
/* the destructive trash icon disappears on the navy band */
.group-row .text-destructive { color: var(--grp-danger) !important; }
/* ghost hover's pale accent swallowed the light icons; :not keeps the rename Save button primary */
.group-row button:not(.bg-primary):hover { background-color: rgb(255 255 255 / 0.15) !important; color: inherit !important; }

.group-child,
.group-child > td { background-color: var(--grp-child-bg) !important; color: var(--grp-child-fg); border-bottom-color: var(--grp-child-line); }
.group-child:hover,
.group-child:hover > td { background-color: var(--grp-child-bg-hover) !important; }
.group-child-last > td { border-bottom: 2px solid var(--grp-child-bar) !important; }

/* one shadow on tfoot, not a rule per cell: pinned sticky cells snap to their own pixel grid and stepped the line by 1px */
#table_list tfoot {
  box-shadow:
    0 -2px 0 hsl(var(--foreground) / 0.8),
    0 -8px 8px -6px rgb(0 0 0 / 0.15),
    /* cap below: at fractional zoom a sub-pixel seam under the stuck footer showed the rows behind it */
    0 2px 0 hsl(var(--card));
}
/* scrim while rows pass under the stuck footer, so a half-cut row fades out instead of reading as a stray line */
.footer-floating #table_list tfoot {
  box-shadow:
    0 -2px 0 hsl(var(--foreground) / 0.8),
    0 -14px 10px -2px hsl(var(--card) / 0.92),
    0 2px 0 hsl(var(--card));
}
/* card bg, not muted: muted matched the gray zebra so the total read as one more row */
.total-row > td,
.filtered-total-row > td {
  background-color: hsl(var(--card)) !important;
  border-right-style: hidden;
  font-variant-numeric: tabular-nums;
}
.total-row > td {
  color: hsl(var(--foreground));
  font-weight: 700;
}
/* lighter than the total, so the grand total still reads as the final figure */
.filtered-total-row > td {
  color: hsl(var(--foreground) / 0.75);
  font-weight: 600;
  border-bottom-color: hsl(var(--foreground) / 0.3);
}
.filtered-count {
  display: inline-block;
  min-width: 1.5em;
  margin-left: 4px;
  padding: 0 6px;
  border-radius: 9999px;
  background-color: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
  font-size: 0.75rem;
  font-weight: 600;
  text-align: center;
}
</style>
