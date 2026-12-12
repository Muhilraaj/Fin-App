import { labelsApi } from './labelsApi';
import { expenseApi } from './expenseApi';
import { incomeApi } from './incomeApi';
import { showSnackbar } from '../slices/snackbarSlice';

const assetLabels = { type: 'Labels', id: 'assets' };
export const { useGetAssetLabelsQuery, useSaveAssetLabelMutation } = labelsApi.injectEndpoints({
  endpoints: (builder) => ({
    getAssetLabels: builder.query({
      query: () => '/settings/asset-labels',
      providesTags: [assetLabels],
      keepUnusedDataFor: 0,
    }),
    saveAssetLabel: builder.mutation({
      query: (body) => ({ url: '/settings/asset-labels', method: 'POST', body }),
      invalidatesTags: [assetLabels],
    }),
  }),
});

const transactions = expenseApi.enhanceEndpoints({ addTagTypes: ['Assets'] });
export const { useGetAssetsQuery, useRecordAssetTradeMutation } = transactions.injectEndpoints({
  endpoints: (builder) => ({
    getAssets: builder.query({
      query: () => '/assets',
      providesTags: ['Assets'],
      keepUnusedDataFor: 0,
    }),
    recordAssetTrade: builder.mutation({
      query: ({ assetId, body, version, deleting }) => ({
        url: assetId ? '/assets/' + encodeURIComponent(assetId) + '/transactions' : '/assets',
        method: deleting ? 'DELETE' : version ? 'PATCH' : 'POST',
        headers: version ? { 'If-Match': version } : undefined,
        body,
      }),
      invalidatesTags: ['Assets', 'Expenses'],
      async onQueryStarted({ body }, { dispatch, queryFulfilled }) {
        // Cash may have been saved even if the final asset update failed.
        await queryFulfilled.catch(({ error }) => {
          if (body.retry && error?.data?.code === 'asset_cash_conflict') {
            dispatch(showSnackbar({ type: 'error', message: error.data.error }));
          }
        });
        dispatch(incomeApi.util.invalidateTags(['Income']));
      },
    }),
  }),
});
