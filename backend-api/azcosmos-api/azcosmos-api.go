package azcosmosapi

import (
	"context"
	"encoding/json"

	"github.com/Azure/azure-sdk-for-go/sdk/data/azcosmos"
)

func ExecuteQuery(databaseid string, containerid string, queryString string, _ int) []map[string]interface{} {
	var result []map[string]interface{}
	err := ForEachItem(context.Background(), databaseid, containerid, queryString, nil, func(item map[string]interface{}) {
		result = append(result, item)
	})
	if err != nil {
		panic(err)
	}
	return result
}

func ForEachItem(ctx context.Context, databaseID, containerID, query string, parameters []azcosmos.QueryParameter, visit func(map[string]interface{})) error {
	container, err := cosmosContainer(databaseID, containerID)
	if err != nil {
		return err
	}
	pager := container.NewQueryItemsPager(query, partitionKey(), &azcosmos.QueryOptions{QueryParameters: parameters})
	for pager.More() {
		page, err := pager.NextPage(ctx)
		if err != nil {
			return err
		}
		for _, raw := range page.Items {
			var item map[string]interface{}
			if err := json.Unmarshal(raw, &item); err != nil {
				return err
			}
			visit(item)
		}
	}
	return nil
}

func QueryHasItems(ctx context.Context, databaseID, containerID, query string, parameters []azcosmos.QueryParameter) (bool, error) {
	container, err := cosmosContainer(databaseID, containerID)
	if err != nil {
		return false, err
	}
	pager := container.NewQueryItemsPager(query, partitionKey(), &azcosmos.QueryOptions{QueryParameters: parameters})
	for pager.More() {
		page, err := pager.NextPage(ctx)
		if err != nil {
			return false, err
		}
		if len(page.Items) > 0 {
			return true, nil
		}
	}
	return false, nil
}

func LeftJoin(firstData *[]map[string]interface{}, secondData *[]map[string]interface{}, key1 string, key2 string) *[]map[string]interface{} {
	var finalResult = make([]map[string]interface{}, 0)
	var mapSecond = make(map[string]*map[string]interface{})
	for i := 0; i < len(*secondData); i++ {
		mapSecond[(*secondData)[i][key2].(string)] = &(*secondData)[i]
	}
	for i := 0; i < len(*firstData); i++ {
		for k, v := range *mapSecond[(*firstData)[i][key1].(string)] {
			(*firstData)[i][k] = v
		}
		delete((*firstData)[i], key1)
		delete((*firstData)[i], key2)
		finalResult = append(finalResult, (*firstData)[i])
	}
	return &finalResult
}
func InnerJoin(firstData *[]map[string]interface{}, secondData *[]map[string]interface{}, key1 string, key2 string) *[]map[string]interface{} {
	var finalResult = make([]map[string]interface{}, 0)
	var mapSecond = make(map[string]*map[string]interface{})
	for i := 0; i < len(*secondData); i++ {
		mapSecond[(*secondData)[i][key2].(string)] = &(*secondData)[i]
	}
	for i := 0; i < len(*firstData); i++ {
		if item := mapSecond[(*firstData)[i][key1].(string)]; item != nil {
			for k, v := range *mapSecond[(*firstData)[i][key1].(string)] {
				(*firstData)[i][k] = v
			}
			delete((*firstData)[i], key1)
			delete((*firstData)[i], key2)
			finalResult = append(finalResult, (*firstData)[i])
		}
	}
	return &finalResult
}
